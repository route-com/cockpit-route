use super::*;
use crate::modules::codex_device_restrictions as restrictions;
use futures::{stream, StreamExt};
use std::collections::BTreeMap;

#[derive(Serialize)]
pub struct Workspace {
    id: String,
    name: String,
    plan: Option<String>,
    quota: Option<CodexQuota>,
    error: Option<String>,
}

#[derive(Serialize)]
pub struct WorkspaceReport {
    rows: Vec<Workspace>,
    directory_unavailable: bool,
}

fn workspace(id: String, name: Option<String>, plan: Option<String>) -> Workspace {
    Workspace {
        name: name.unwrap_or_else(|| id.clone()),
        id,
        plan,
        quota: None,
        error: None,
    }
}

// A token scoped to another workspace may return HTTP 200 with its default account.
// In that case the response does not establish usage for the requested workspace.
fn verified_scope(body: &serde_json::Value, id: &str, bound: bool) -> bool {
    match body.get("account_id").and_then(|v| v.as_str()) {
        Some(actual) => actual == id,
        None => bound,
    }
}

async fn read_workspace(
    account: &CodexAccount,
    id: &str,
    bound: bool,
) -> Result<FetchQuotaResult, String> {
    restrictions::ensure_allowed(&account.id, restrictions::QUOTA).await?;
    if bound {
        return fetch_quota(account).await;
    }
    let client = crate::modules::codex_proxy_runtime::client_builder(
        account,
        reqwest::Client::builder().timeout(std::time::Duration::from_secs(12)),
    )
    .await?
    .build()
    .map_err(|_| "连接失败")?;
    let headers = build_subscription_headers(account, "/backend-api/wham/usage", Some(id))?;
    let started = restrictions::now();
    let res = client
        .get(USAGE_URL)
        .headers(headers)
        .send()
        .await
        .map_err(|_| "无法连接额度服务")?;
    let status = res.status();
    let body = res.text().await.map_err(|_| "无法读取响应")?;
    if !status.is_success() {
        if restrictions::explicit_message(&body) {
            restrictions::observe_account(
                account,
                restrictions::QUOTA,
                "usage_response",
                started,
                true,
            )
            .await;
            return Err(restrictions::paused_message());
        }
        return Err(format!(
            "HTTP {}，请为此空间单独登录或稍后刷新",
            status.as_u16()
        ));
    }
    let payload: serde_json::Value = serde_json::from_str(&body).map_err(|_| "无效额度响应")?;
    if !verified_scope(&payload, id, false) {
        return Err("无法确认响应所属空间，请为此空间单独登录".into());
    }
    if let (Some(expected), Some(actual)) =
        (account.user_id.as_deref(), payload["user_id"].as_str())
    {
        if expected != actual {
            return Err("此额度响应属于不同用户".into());
        }
    }
    let usage: UsageResponse = serde_json::from_value(payload).map_err(|_| "额度格式不可用")?;
    Ok(FetchQuotaResult {
        quota: parse_quota_from_usage(&usage, &body)?,
        plan_type: usage.plan_type,
    })
}

#[tauri::command]
pub async fn codex_workspace_quotas(account_id: String) -> Result<WorkspaceReport, String> {
    let saved = codex_account::load_account(&account_id).ok_or("账号不存在")?;
    if !codex_account::is_standard_oauth_account(&saved) {
        return Err("请选择 Codex OAuth 登录账号".into());
    }
    restrictions::ensure_allowed(&saved.id, restrictions::QUOTA).await?;
    let account = codex_account::prepare_account_for_quota_query(&account_id).await?;
    let directory = fetch_workspace_directory(&account).await;
    let mut items = BTreeMap::new();
    let mut unavailable = directory.is_err();
    if let Ok(payload) = directory {
        let records = collect_subscription_account_records(&payload);
        unavailable |= records.is_empty();
        for record in records {
            let Some((fields, _)) = account_check_record_parts(&record) else {
                continue;
            };
            let id =
                account_check_workspace_id(&record, account.account_id.as_deref()).or_else(|| {
                    record.key.clone().filter(|s| {
                        uuid::Uuid::parse_str(s).is_ok()
                            || s.starts_with("account-")
                            || s.starts_with("acct_")
                    })
                });
            let Some(id) = id else {
                unavailable = true;
                continue;
            };
            let name = extract_account_record_field(
                fields,
                &[
                    "name",
                    "display_name",
                    "account_name",
                    "workspace_name",
                    "organization_name",
                    "title",
                ],
            );
            items.insert(
                id.clone(),
                workspace(id, name, account_check_record_plan_type(&record)),
            );
        }
    }
    let mut bindings = BTreeMap::new();
    for saved in codex_account::list_accounts()
        .into_iter()
        .filter(|a| {
            !account.email.trim().is_empty()
                && a.email.eq_ignore_ascii_case(&account.email)
                && codex_account::is_standard_oauth_account(a)
        })
        .chain(std::iter::once(account.clone()))
    {
        if let Some(id) = saved.account_id.as_ref().filter(|id| !id.is_empty()) {
            items.entry(id.clone()).or_insert_with(|| {
                workspace(
                    id.clone(),
                    saved.account_name.clone(),
                    saved.plan_type.clone(),
                )
            });
            bindings.insert(id.clone(), saved.id);
        }
    }
    let rows = stream::iter(items.into_values())
        .map(|mut row| {
            let account = &account;
            let saved_id = bindings.get(&row.id);
            async move {
                let result = async {
                    let bound = match saved_id {
                        Some(id) if id != &account.id => {
                            restrictions::ensure_allowed(id, restrictions::QUOTA).await?;
                            Some(codex_account::prepare_account_for_quota_query(id).await?)
                        }
                        _ => None,
                    };
                    let credential = bound.as_ref().unwrap_or(account);
                    read_workspace(
                        credential,
                        &row.id,
                        credential.account_id.as_deref() == Some(&row.id),
                    )
                    .await
                }
                .await;
                match result {
                    Ok(mut result) => {
                        result.quota.raw_data = None;
                        row.quota = Some(result.quota);
                        if result.plan_type.is_some() {
                            row.plan = result.plan_type;
                        }
                    }
                    Err(err) => {
                        row.error = Some(if saved_id.is_some() {
                            "此空间的登录无法读取额度，请检查授权后重试".into()
                        } else {
                            err
                        })
                    }
                }
                row
            }
        })
        .buffered(3)
        .collect()
        .await;
    Ok(WorkspaceReport {
        rows,
        directory_unavailable: unavailable,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn does_not_attribute_a_default_or_unidentified_response_to_another_workspace() {
        assert!(!verified_scope(
            &serde_json::json!({"account_id":"a"}),
            "b",
            false
        ));
        assert!(!verified_scope(&serde_json::json!({}), "b", false));
        assert!(verified_scope(
            &serde_json::json!({"account_id":"b"}),
            "b",
            false
        ));
    }
}
