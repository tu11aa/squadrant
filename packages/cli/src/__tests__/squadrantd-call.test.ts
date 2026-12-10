// squadrantdCall used to treat ANY failure as "daemon down": a 5s timeout on a busy
// daemon (or a daemon-reported error) ran ensureDaemon and re-sent the same request up
// to three times — a daemon that was merely slow got the request twice (an extra
// message / spawn) and a captain-role caller could reconcile the daemon for nothing.
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@squadrant/core", async (orig) => ({
  ...(await orig<typeof import("@squadrant/core")>()),
  sendRequest: vi.fn(),
  ensureDaemon: vi.fn(),
}));

import { sendRequest, ensureDaemon } from "@squadrant/core";
import { squadrantdCall } from "../commands/crew-control.js";

const UNREACHABLE = new Error("control plane unavailable: cannot reach squadrantd socket");

beforeEach(() => { vi.resetAllMocks(); });

describe("squadrantdCall", () => {
  it("a timeout (busy daemon) is thrown as-is: no ensureDaemon, no re-send", async () => {
    vi.mocked(sendRequest).mockRejectedValue(new Error("control plane unavailable: request timed out"));
    await expect(squadrantdCall({ kind: "event" })).rejects.toThrow(/timed out/);
    expect(sendRequest).toHaveBeenCalledTimes(1);
    expect(ensureDaemon).not.toHaveBeenCalled();
  });

  it("a daemon-reported error is thrown as-is: no ensureDaemon, no re-send", async () => {
    vi.mocked(sendRequest).mockRejectedValue(new Error("task not found"));
    await expect(squadrantdCall({ kind: "status" })).rejects.toThrow("task not found");
    expect(sendRequest).toHaveBeenCalledTimes(1);
    expect(ensureDaemon).not.toHaveBeenCalled();
  });

  it("an unreachable socket still self-heals and retries, naming the caller", async () => {
    vi.mocked(sendRequest).mockRejectedValueOnce(UNREACHABLE).mockResolvedValueOnce("ok");
    await expect(squadrantdCall({ kind: "list" })).resolves.toBe("ok");
    expect(ensureDaemon).toHaveBeenCalledWith(undefined, { caller: "squadrantdCall fallback" });
    expect(sendRequest).toHaveBeenCalledTimes(2);
  });
});

describe("squadrantdCall after the request was written", () => {
  it("a 'may or may not have been delivered' error is thrown as-is: never re-sent", async () => {
    vi.mocked(sendRequest).mockRejectedValue(new Error(
      "control plane: connection lost after the request was sent — it may or may not have been delivered; check (e.g. `squadrant crew list`) before retrying (ECONNRESET)",
    ));
    await expect(squadrantdCall({ kind: "event" })).rejects.toThrow(/may or may not have been delivered/);
    expect(sendRequest).toHaveBeenCalledTimes(1);
    expect(ensureDaemon).not.toHaveBeenCalled();
  });

  it("a retry that is written and then times out is thrown, not looped into 'unreachable' (never re-sent a third time)", async () => {
    vi.mocked(sendRequest)
      .mockRejectedValueOnce(UNREACHABLE)
      .mockRejectedValueOnce(new Error("control plane unavailable: request timed out"));
    await expect(squadrantdCall({ kind: "plugin-submit" })).rejects.toThrow(/timed out/);
    expect(sendRequest).toHaveBeenCalledTimes(2);
  });

  it("a retry the daemon answered with an error is thrown at once, never re-sent (#1196: plugin-thread-*)", async () => {
    vi.mocked(sendRequest)
      .mockRejectedValueOnce(UNREACHABLE)
      .mockRejectedValueOnce(new Error("thread x: something failed after pickup"));
    await expect(squadrantdCall({ kind: "plugin-thread-open" })).rejects.toThrow(/after pickup/);
    expect(sendRequest).toHaveBeenCalledTimes(2);
  });

  it("retries only while the socket stays unreachable", async () => {
    vi.mocked(sendRequest).mockRejectedValueOnce(UNREACHABLE).mockRejectedValueOnce(UNREACHABLE).mockResolvedValueOnce("ok");
    await expect(squadrantdCall({ kind: "list" })).resolves.toBe("ok");
    expect(sendRequest).toHaveBeenCalledTimes(3);
  });
});
