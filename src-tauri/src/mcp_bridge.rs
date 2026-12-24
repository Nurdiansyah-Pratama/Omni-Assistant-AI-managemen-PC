//! Native Rust Stdio MCP (Model Context Protocol, JSON-RPC 2.0) Client & CLI Operator.
//! Allows Omni Assistant's AI Chat to directly operate local MCP-enabled desktop apps:
//! - **Concat** (`concat.exe --mcp auto`) — local CapCut alternative (50+ video editing tools)
//! - **FigCraft** (`figcraft-cli.exe mcp`) — native Rust Figma alternative (27+ UI design tools)
//! - **rclone** (`rclone.exe`) — cloud storage & sync CLI
//! Zero external crates required (pure `std::process` + `serde_json`).

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

struct LiveMcpSession {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
    cached_tools_summary: Option<String>,
}

static MCP_SESSIONS: OnceLock<Mutex<HashMap<String, LiveMcpSession>>> = OnceLock::new();

fn sessions_map() -> &'static Mutex<HashMap<String, LiveMcpSession>> {
    MCP_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

/* ============================================================================
 * Binary & Folder Discovery
 * ============================================================================ */

pub fn find_concat_exe() -> Option<PathBuf> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let cands = [
        PathBuf::from(&local).join("Programs").join("Concat").join("concat.exe"),
        PathBuf::from(r"C:\Program Files\Concat\concat.exe"),
        PathBuf::from(&local).join("Concat").join("concat.exe"),
    ];
    cands.into_iter().find(|p| p.exists())
}

pub fn find_figcraft_dir() -> Option<PathBuf> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let base = PathBuf::from(&local).join("Programs").join("FigCraft");
    if base.join("figcraft.exe").exists() {
        return Some(base);
    }
    if let Ok(rd) = std::fs::read_dir(&base) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() && p.join("figcraft.exe").exists() {
                return Some(p);
            }
        }
    }
    let pf = PathBuf::from(r"C:\Program Files\FigCraft");
    if pf.join("figcraft.exe").exists() {
        return Some(pf);
    }
    None
}

pub fn find_figcraft_exe() -> Option<PathBuf> {
    find_figcraft_dir().map(|d| d.join("figcraft.exe")).filter(|p| p.exists())
}

pub fn find_figcraft_cli_exe() -> Option<PathBuf> {
    find_figcraft_dir()
        .map(|d| d.join("figcraft-cli.exe"))
        .filter(|p| p.exists())
}

pub fn figcraft_agent_roots() -> Vec<PathBuf> {
    let profile = std::env::var("USERPROFILE").unwrap_or_else(|_| ".".to_string());
    let primary = PathBuf::from(&profile)
        .join("Documents")
        .join("ArtCraft")
        .join("Agents")
        .join("FigCraft");
    let _ = std::fs::create_dir_all(&primary);

    let mut roots = vec![primary.clone()];

    // Also include OneDrive-redirected Documents if present (matches FigCraft default on Windows)
    for extra in [
        PathBuf::from(&profile).join("OneDrive").join("Documents").join("ArtCraft").join("Agents").join("FigCraft"),
        PathBuf::from(&profile).join("OneDrive").join("Gambar").join("Dokumen").join("ArtCraft").join("Agents").join("FigCraft"),
    ] {
        if let Some(parent_doc) = extra.parent().and_then(|p| p.parent()).and_then(|p| p.parent()) {
            if parent_doc.exists() {
                let _ = std::fs::create_dir_all(&extra);
                if extra.exists() && !roots.contains(&extra) {
                    roots.push(extra);
                }
            }
        }
    }
    roots
}

pub fn find_rclone_exe() -> Option<PathBuf> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let winget_dir = PathBuf::from(&local)
        .join("Microsoft")
        .join("WinGet")
        .join("Packages")
        .join("Rclone.Rclone_Microsoft.Winget.Source_8wekyb3d8bbwe");
    if let Ok(rd) = std::fs::read_dir(&winget_dir) {
        for entry in rd.flatten() {
            let candidate = entry.path().join("rclone.exe");
            if candidate.exists() {
                return Some(candidate);
            }
        }
    }
    None
}

/* ============================================================================
 * JSON-RPC 2.0 Stdio MCP Session Implementation
 * ============================================================================ */

impl LiveMcpSession {
    fn spawn_for(server: &str) -> Result<Self, String> {
        let mut cmd = match server {
            "concat" => {
                let exe = find_concat_exe()
                    .ok_or_else(|| "Concat (concat.exe) belum terpasang.".to_string())?;
                let mut c = Command::new(&exe);
                c.args(["--mcp", "auto"]);
                if let Some(dir) = exe.parent() {
                    c.current_dir(dir);
                }
                c
            }
            "figcraft" => {
                let cli = find_figcraft_cli_exe()
                    .ok_or_else(|| "FigCraft CLI (figcraft-cli.exe) belum terpasang.".to_string())?;
                let roots = figcraft_agent_roots();
                let mut c = Command::new(&cli);
                c.arg("mcp");
                for r in &roots {
                    c.arg("--automation-read-root").arg(r);
                    c.arg("--automation-write-root").arg(r);
                }
                c.args(["--when-closed", "headless", "--timeout", "45"]);
                if let Some(dir) = cli.parent() {
                    c.current_dir(dir);
                }
                c
            }
            other => return Err(format!("MCP server '{other}' tidak didukung.")),
        };

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Gagal memulai MCP server {server}: {e}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| format!("Stdin tidak tersedia untuk MCP {server}."))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| format!("Stdout tidak tersedia untuk MCP {server}."))?;

        let mut sess = Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            next_id: 1,
            cached_tools_summary: None,
        };

        // MCP Initialize Handshake
        let _init = sess.rpc(
            "initialize",
            json!({
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": { "name": "omni-assistant", "version": env!("CARGO_PKG_VERSION") }
            }),
        )?;
        sess.send_notification("notifications/initialized", None)?;
        Ok(sess)
    }

    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn send_notification(&mut self, method: &str, params: Option<Value>) -> Result<(), String> {
        let mut msg = json!({
            "jsonrpc": "2.0",
            "method": method,
        });
        if let Some(p) = params {
            msg["params"] = p;
        }
        let line = serde_json::to_string(&msg).map_err(|e| e.to_string())?;
        writeln!(self.stdin, "{line}").map_err(|e| format!("MCP write gagal: {e}"))?;
        self.stdin.flush().map_err(|e| format!("MCP flush gagal: {e}"))
    }

    fn rpc(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;

        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        let line = serde_json::to_string(&req).map_err(|e| e.to_string())?;
        writeln!(self.stdin, "{line}").map_err(|e| format!("MCP write gagal: {e}"))?;
        self.stdin.flush().map_err(|e| format!("MCP flush gagal: {e}"))?;

        // Read lines until we get the JSON-RPC response matching `id` (skipping progress notifications)
        let mut buf = String::new();
        for _ in 0..200 {
            buf.clear();
            let n = self
                .stdout
                .read_line(&mut buf)
                .map_err(|e| format!("MCP read gagal: {e}"))?;
            if n == 0 {
                return Err("MCP server menutup koneksi sebelum merespons.".to_string());
            }
            let trimmed = buf.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            if v.get("id").and_then(|x| x.as_u64()) == Some(id) {
                if let Some(err) = v.get("error") {
                    let em = err["message"]
                        .as_str()
                        .unwrap_or("MCP JSON-RPC error")
                        .to_string();
                    return Err(em);
                }
                return Ok(v.get("result").cloned().unwrap_or(Value::Null));
            }
        }
        Err("Timeout menunggu balasan JSON-RPC dari MCP server.".to_string())
    }
}

impl Drop for LiveMcpSession {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn with_session<T, F>(server: &str, f: F) -> Result<T, String>
where
    F: FnOnce(&mut LiveMcpSession) -> Result<T, String>,
{
    let key = server.trim().to_ascii_lowercase();
    let mut map = sessions_map()
        .lock()
        .map_err(|_| "MCP session lock error".to_string())?;

    let needs_spawn = match map.get_mut(&key) {
        Some(s) => !s.is_alive(),
        None => true,
    };
    if needs_spawn {
        map.remove(&key);
        let fresh = LiveMcpSession::spawn_for(&key)?;
        map.insert(key.clone(), fresh);
    }

    let sess = map
        .get_mut(&key)
        .ok_or_else(|| "MCP session unavailable".to_string())?;
    let res = f(sess);
    if res.is_err() && !sess.is_alive() {
        map.remove(&key);
    }
    res
}

#[allow(dead_code)]
pub fn reset_mcp_session(server: &str) {
    let key = server.trim().to_ascii_lowercase();
    if let Ok(mut map) = sessions_map().lock() {
        map.remove(&key);
    }
}

/// Returns compact list of all tools exposed by Concat or FigCraft MCP server (with arg keys).
pub fn list_mcp_tools(server: &str) -> Result<String, String> {
    with_session(server, |sess| {
        if let Some(ref cached) = sess.cached_tools_summary {
            return Ok(cached.clone());
        }
        let res = sess.rpc("tools/list", json!({}))?;
        let tools = res["tools"].as_array().cloned().unwrap_or_default();
        let mut lines = Vec::with_capacity(tools.len() + 2);
        if server == "figcraft" {
            let roots = figcraft_agent_roots();
            let root_s = roots
                .first()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            lines.push(format!(
                "FigCraft MCP aktif ({} tools). Folder kerja agent: {}",
                tools.len(),
                root_s
            ));
        } else {
            lines.push(format!("Concat MCP aktif ({} tools).", tools.len()));
        }
        for t in &tools {
            let name = t["name"].as_str().unwrap_or("?");
            let desc = t["description"]
                .as_str()
                .unwrap_or("")
                .lines()
                .next()
                .unwrap_or("")
                .chars()
                .take(90)
                .collect::<String>();
            let req_keys: Vec<&str> = t["inputSchema"]["required"]
                .as_array()
                .map(|a| a.iter().filter_map(|v| v.as_str()).collect())
                .unwrap_or_default();
            let props: Vec<&str> = t["inputSchema"]["properties"]
                .as_object()
                .map(|o| o.keys().map(|k| k.as_str()).take(8).collect())
                .unwrap_or_default();
            let args_hint = if !req_keys.is_empty() {
                format!("req:[{}] props:[{}]", req_keys.join(","), props.join(","))
            } else if !props.is_empty() {
                format!("props:[{}]", props.join(","))
            } else {
                "{}".to_string()
            };
            lines.push(format!("- {name} ({args_hint}): {desc}"));
        }
        let out = lines.join("\n");
        sess.cached_tools_summary = Some(out.clone());
        Ok(out)
    })
}

/// Executes any tool exposed by Concat or FigCraft MCP server and returns concise text/JSON output.
pub fn call_mcp_tool(server: &str, tool_name: &str, arguments: Value) -> Result<String, String> {
    let clean_tool = tool_name.trim();
    if clean_tool.is_empty() {
        return Err("Nama tool MCP tidak boleh kosong.".to_string());
    }
    let args_obj = if arguments.is_object() {
        arguments
    } else {
        json!({})
    };

    with_session(server, |sess| {
        let res = sess.rpc(
            "tools/call",
            json!({
                "name": clean_tool,
                "arguments": args_obj
            }),
        )?;

        let is_err = res["isError"].as_bool().unwrap_or(false);
        let mut parts = Vec::new();
        if let Some(arr) = res["content"].as_array() {
            for item in arr {
                let kind = item["type"].as_str().unwrap_or("text");
                if kind == "text" {
                    if let Some(txt) = item["text"].as_str() {
                        parts.push(txt.to_string());
                    }
                } else if kind == "image" {
                    let mime = item["mimeType"].as_str().unwrap_or("image/png");
                    let b64_len = item["data"].as_str().map(|s| s.len()).unwrap_or(0);
                    parts.push(format!("[Image {mime}, {b64_len} bytes base64]"));
                } else {
                    parts.push(item.to_string());
                }
            }
        }

        let combined = if parts.is_empty() {
            res.to_string()
        } else {
            parts.join("\n")
        };

        // Keep LLM context clean & bounded
        let bounded: String = if combined.chars().count() > 5500 {
            let head: String = combined.chars().take(5500).collect();
            format!("{head}\n... (dipotong agar ringkas)")
        } else {
            combined
        };

        if is_err {
            Err(bounded)
        } else {
            Ok(bounded)
        }
    })
}

/* ============================================================================
 * Direct Safe CLI Execution for rclone
 * ============================================================================ */

pub fn run_rclone_cli(args: &[String]) -> Result<String, String> {
    let exe = find_rclone_exe().ok_or_else(|| "rclone.exe belum ditemukan.".to_string())?;
    if args.is_empty() {
        return Err("Berikan argumen perintah rclone (mis. [\"listremotes\"] atau [\"version\"]).".to_string());
    }
    // Block destructive delete/purge without explicit interactive terminal
    let first = args[0].trim().to_ascii_lowercase();
    if matches!(first.as_str(), "purge" | "delete" | "deletefile") {
        return Err("Perintah hapus rclone (purge/delete) sebaiknya dijalankan langsung di terminal rclone agar aman.".to_string());
    }

    let mut cmd = Command::new(&exe);
    cmd.args(args);
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd
        .output()
        .map_err(|e| format!("Gagal menjalankan rclone: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let combined = match (stdout.is_empty(), stderr.is_empty()) {
        (false, true) => stdout,
        (true, false) => stderr,
        (false, false) => format!("{stdout}\n{stderr}"),
        (true, true) => "(selesai tanpa output)".to_string(),
    };
    let bounded: String = combined.chars().take(4500).collect();
    if out.status.success() {
        Ok(bounded)
    } else {
        Err(format!("rclone keluar dengan kode {:?}:\n{bounded}", out.status.code()))
    }
}

pub fn shutdown_all_sessions() {
    if let Ok(mut map) = sessions_map().lock() {
        map.clear();
    }
}

#[allow(dead_code)]
pub fn open_file_in_app(exe: &Path, file_or_dir: Option<&str>) -> Result<(), String> {
    let mut cmd = Command::new(exe);
    if let Some(target) = file_or_dir.map(str::trim).filter(|s| !s.is_empty()) {
        cmd.arg(target);
    }
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Gagal menjalankan {}: {e}", exe.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_mcp_bridge_concat_and_figcraft() {
        if find_concat_exe().is_some() {
            let list = list_mcp_tools("concat").expect("Concat MCP tools/list should succeed");
            assert!(list.contains("project_create"), "Concat tools should include project_create");
        }
        if find_figcraft_cli_exe().is_some() {
            let list = list_mcp_tools("figcraft").expect("FigCraft MCP tools/list should succeed");
            assert!(list.contains("create_node"), "FigCraft tools should include create_node");
        }
        shutdown_all_sessions();
    }
}
