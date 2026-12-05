//! On-demand local samples. Only aggregate counts and timings cross the IPC boundary.
use super::protobuf::{parse_gen_metadata_proto, parse_step_metadata_slim};
use super::types::ClientSourceKind;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedSample {
    count: usize,
    units: u64,
    duration_ms: f64,
    first_ms: Vec<f64>,
}

impl SpeedSample {
    fn record(&mut self, units: u64, duration: f64) {
        if units > 0 && duration > 0.0 {
            self.count += 1;
            self.units = self.units.saturating_add(units);
            self.duration_ms += duration;
        }
    }
}

fn codex_event(
    line: &[u8],
    start: i64,
    end: i64,
    seen: &mut HashSet<String>,
    sample: &mut SpeedSample,
) {
    if !line.windows(15).any(|w| w == b"\"task_complete\"") {
        return;
    }
    let Ok(event) = serde_json::from_slice::<serde_json::Value>(line) else {
        return;
    };
    let p = &event["payload"];
    if event["type"] != "event_msg" || p["type"] != "task_complete" || !p["error"].is_null() {
        return;
    }
    let Some(ts) = event["timestamp"]
        .as_str()
        .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
    else {
        return;
    };
    if !(start..=end).contains(&ts.timestamp()) {
        return;
    }
    let Some(id) = p["turn_id"].as_str().filter(|x| !x.is_empty()) else {
        return;
    };
    if !seen.insert(id.to_owned()) {
        return;
    }
    if let Some(ms) = p["time_to_first_token_ms"].as_u64() {
        sample.first_ms.push(ms as f64);
    }
    if let (Some(text), Some(ms)) = (p["last_agent_message"].as_str(), p["duration_ms"].as_u64()) {
        sample.record(text.chars().count() as u64, ms as f64);
    }
}

pub fn codex(start: i64, end: i64) -> Result<SpeedSample, String> {
    let path = crate::modules::account::get_data_dir()?.join("codex_session_usage.sqlite");
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    let mut stmt = conn.prepare("SELECT file_path FROM session_usage_events WHERE timestamp BETWEEN ?1 AND ?2 GROUP BY file_path ORDER BY MAX(timestamp) DESC LIMIT 8").map_err(|e| e.to_string())?;
    let paths = stmt
        .query_map([start, end], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut sample = SpeedSample::default();
    let mut seen = HashSet::new();
    for path in paths {
        let path = PathBuf::from(path.map_err(|e| e.to_string())?);
        let mut file = match std::fs::File::open(&path) {
            Ok(f) => f,
            Err(_) => continue,
        };
        let length = file.metadata().map_err(|e| e.to_string())?.len();
        const LIMIT: u64 = 2 * 1024 * 1024;
        file.seek(SeekFrom::Start(length.saturating_sub(LIMIT)))
            .map_err(|e| e.to_string())?;
        let mut buf = Vec::new();
        file.take(LIMIT)
            .read_to_end(&mut buf)
            .map_err(|e| e.to_string())?;
        for line in buf.split(|b| *b == b'\n') {
            codex_event(line, start, end, &mut seen, &mut sample);
        }
    }
    Ok(sample)
}

fn ag_database(
    path: &Path,
    start: i64,
    end: i64,
    sample: &mut SpeedSample,
) -> rusqlite::Result<()> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut query = conn.prepare("SELECT data FROM gen_metadata ORDER BY idx DESC LIMIT 128")?;
    let mut step = conn.prepare("SELECT metadata FROM steps WHERE idx=?1 AND step_type=15")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let raw = row.get_ref(0)?;
        let Ok(bytes) = raw.as_blob() else {
            continue;
        };
        let meta = parse_gen_metadata_proto(bytes);
        let mut timestamp = None;
        for index in &meta.step_indices {
            let ts = step
                .query_row([*index as i64], |r| {
                    Ok(r.get_ref(0)?
                        .as_blob()
                        .ok()
                        .and_then(|b| parse_step_metadata_slim(b).timestamp_ms))
                })
                .optional()?
                .flatten();
            if ts.is_some() {
                timestamp = ts;
                break;
            }
        }
        if !timestamp.is_some_and(|ts| (start..=end).contains(&ts.div_euclid(1000))) {
            continue;
        }
        if let Some(first) = meta.time_to_first_token {
            sample.first_ms.push(first.as_secs_f64() * 1000.0);
        }
        if let (Some(usage), Some(stream)) = (meta.usage, meta.streaming_duration) {
            if stream.as_millis() >= 50 {
                sample.record(usage.output_tokens, stream.as_secs_f64() * 1000.0);
            }
        }
    }
    Ok(())
}

pub fn antigravity(start: i64, end: i64) -> Result<SpeedSample, String> {
    let entry = super::run_coordinated_scan(super::resolve_storage_dir()?, false, true)?;
    let scan = &entry.scan;
    let mut conversations: Vec<_> = scan
        .conversations
        .iter()
        .filter(|c| {
            !c.usage_only
                && c.last_modified_ms
                    .is_none_or(|t| t.div_euclid(1000) >= start)
                && c.created_at_ms.is_none_or(|t| t.div_euclid(1000) <= end)
        })
        .collect();
    conversations.sort_by_key(|c| std::cmp::Reverse(c.last_modified_ms));
    let mut sample = SpeedSample::default();
    for c in conversations.into_iter().take(8) {
        let root = match c.summary.client_source {
            ClientSourceKind::Cli => scan.cli_data_dir.as_ref().unwrap_or(&scan.data_dir),
            ClientSourceKind::Desktop => &scan.data_dir,
        };
        let id = &c.summary.conversation_id;
        if Path::new(id).file_name().and_then(|s| s.to_str()) != Some(id) {
            continue;
        }
        let path = root.join("conversations").join(format!("{id}.db"));
        if path.is_file() {
            // Older or transcript-only histories may lack generation metadata.
            match ag_database(&path, start, end, &mut sample) {
                Err(rusqlite::Error::SqliteFailure(_, Some(ref msg)))
                    if msg.contains("no such table") =>
                {
                    ()
                }
                other => other.map_err(|e| e.to_string())?,
            }
        }
    }
    Ok(sample)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn counts_final_unicode_characters_once_and_respects_time_range() {
        let input = serde_json::json!({
            "type": "event_msg", "timestamp": "1970-01-01T00:01:00Z",
            "payload": { "type": "task_complete", "turn_id": "turn-1", "last_agent_message": "你🙂a",
                "duration_ms": 1500, "time_to_first_token_ms": 200 }
        }).to_string();
        let mut seen = HashSet::new();
        let mut sample = SpeedSample::default();
        for (start, end) in [(61, 65), (10, 60), (10, 60)] {
            codex_event(input.as_bytes(), start, end, &mut seen, &mut sample);
        }
        assert_eq!(
            (sample.count, sample.units, sample.duration_ms),
            (1, 3, 1500.0)
        );
        assert_eq!(sample.first_ms, vec![200.0]);
    }
}
