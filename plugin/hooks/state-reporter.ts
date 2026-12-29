// Reports the session's input box and busy state to the daemon. Pure: the post is injected.
// A reported state may only make the daemon defer typing; it never authorises it.

export type InputState = "empty" | "draft" | "dialog";

/** `post` resolves true only when the daemon took the event (HTTP 200). */
export function createStateReporter(d: { post(body: object): Promise<boolean> }): {
  input(text: string): void;
  session(status: string, waitingFor?: string): void;
  rehello(): void;
} {
  let boxText = "";
  let status: string | undefined;
  let waitingFor: string | undefined;
  let postedInput: InputState | undefined;
  let postedSession: string | undefined;
  let inFlight = false;
  // Bumped by rehello: a post that lands after it went to the old handle and is not counted.
  let epoch = 0;

  const inputState = (): InputState => (status === "waiting" ? "dialog" : boxText.length > 0 ? "draft" : "empty");
  // One post at a time, and each send reads the current state: posts land in order and the latest value wins.
  // A failed post is not retried here; the next change or the 1 s input tick sends it again.
  const flush = (): void => {
    if (inFlight) return;
    let body: object;
    let record: () => void;
    const state = inputState();
    const key = status === undefined ? undefined : status + "|" + (waitingFor ?? "");
    if (state !== postedInput) {
      body = { kind: "input", state };
      record = () => (postedInput = state);
    } else if (key !== undefined && key !== postedSession) {
      body = { kind: "session", status, ...(waitingFor ? { waitingFor } : {}) };
      record = () => (postedSession = key);
    } else {
      return;
    }
    inFlight = true;
    const mine = epoch;
    let sent: Promise<boolean>;
    try {
      sent = d.post(body);
    } catch {
      // harmless: counts as not sent, and the next change sends it again
      sent = Promise.resolve(false);
    }
    void sent
      .then((ok) => ok === true, () => /* harmless: not sent, and the next change sends it again */ false)
      .then((ok) => {
        inFlight = false;
        if (ok && mine === epoch) record();
        if (ok || mine !== epoch) flush();
      });
  };
  return {
    input(text) {
      boxText = text;
      flush();
    },
    session(s, w) {
      status = s;
      waitingFor = w;
      flush();
    },
    rehello() {
      epoch++;
      postedInput = undefined;
      postedSession = undefined;
      flush();
    },
  };
}
