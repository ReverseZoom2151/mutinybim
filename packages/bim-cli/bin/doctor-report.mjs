// Kept independent of tsx and the workspaces so doctor can diagnose startup.
export function runtimeCheck(version) {
  const [major, minor] = version.split(".").map(Number);
  const supported = major > 22 || (major === 22 && minor >= 13);
  return {
    id: "node",
    status: supported ? "ok" : "failed",
    message: supported ? `Node ${version}.` : `Node ${version} is too old. Install Node 22.13 or newer.`,
  };
}

export function doctorReport(checks, json) {
  const failed = checks.some((check) => check.status === "failed");
  return {
    code: failed ? 1 : 0,
    text: json
      ? JSON.stringify({ status: failed ? "failed" : "ok", checks }, null, 2)
      : checks.map(({ id, status, message }) => `  ${id} [${status}] ${message}`).join("\n"),
  };
}
