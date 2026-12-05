//! Keep an independent, usage-only snapshot of each imported conversation.
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Write};
use std::path::Path;

use serde::Serialize;
use tempfile::NamedTempFile;

use super::scanner::AntigravityScanner;
use super::types::{ScanResult, ScannedConversation};

const FILE_NAME: &str = "imported-usage-v1.json";
type History = BTreeMap<String, ScannedConversation>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOutcome {
    pub changed: usize,
    pub warnings: usize,
}

fn read(storage: &Path) -> Result<History, String> {
    match File::open(storage.join(FILE_NAME)) {
        Ok(file) => serde_json::from_reader(BufReader::new(file)).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(History::new()),
        Err(e) => Err(e.to_string()),
    }
}

// Scan time can be synthesized for undated sessions. Compare telemetry only.
fn quality(row: &ScannedConversation) -> (usize, usize, u64, u64) {
    (
        row.summary.exact_turn_count,
        row.summary.turn_count,
        row.summary.exact.total_tokens,
        row.summary.estimated.total_tokens,
    )
}

fn usage_only(mut row: ScannedConversation) -> ScannedConversation {
    row.usage_only = true;
    let s = &mut row.summary;
    s.title.clear();
    s.display_title.clone_from(&s.conversation_id);
    s.preview.clear();
    s.parent_title.clear();
    s.agent_name.clear();
    for child in &mut row.children {
        child.title.clone_from(&child.conversation_id);
        child.agent_name.clear();
    }
    row
}

pub(super) fn import_folder(storage: &Path, folder: &Path) -> Result<ImportOutcome, String> {
    if !folder.is_dir() {
        return Err("请选择 Antigravity 会话数据目录".into());
    }
    let mut scanner = AntigravityScanner::new(Some(folder.to_owned()), storage.to_owned(), false);
    let snapshot = scanner.scan(true, true);
    let warnings = snapshot.scan.warnings.len();
    let rows = snapshot
        .conversations
        .into_iter()
        .filter(|row| row.summary.turn_count > 0);
    let mut history = read(storage)?;
    let mut seen = 0;
    let mut changed = 0;
    for row in rows {
        seen += 1;
        let id = &row.summary.conversation_id;
        if history
            .get(id)
            .is_some_and(|old| quality(old) >= quality(&row))
        {
            continue;
        }
        history.insert(id.clone(), usage_only(row));
        changed += 1;
    }
    if seen == 0 {
        return Err("此目录没有可导入的用量记录".into());
    }
    if changed == 0 {
        return Ok(ImportOutcome { changed, warnings });
    }
    fs::create_dir_all(storage).map_err(|e| e.to_string())?;
    let mut tmp = NamedTempFile::new_in(storage).map_err(|e| e.to_string())?;
    {
        let mut writer = BufWriter::new(tmp.as_file_mut());
        serde_json::to_writer(&mut writer, &history).map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())?;
    }
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(storage.join(FILE_NAME))
        .map_err(|e| e.to_string())?;
    Ok(ImportOutcome { changed, warnings })
}

pub(super) fn merge(scan: &mut ScanResult, storage: &Path) -> Result<(), String> {
    for (id, mut row) in read(storage)? {
        row.usage_only = true;
        if let Some(&index) = scan.index_by_id.get(&id) {
            if quality(&row) > quality(&scan.conversations[index]) {
                scan.conversations[index] = row;
            }
        } else {
            scan.index_by_id.insert(id, scan.conversations.len());
            scan.conversations.push(row);
        }
    }
    Ok(())
}
