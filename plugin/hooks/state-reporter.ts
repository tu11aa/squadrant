// Reports the session's input box and busy state to the daemon. Pure: the post is injected.
// A reported state may only make the daemon defer typing; it never authorises it.

export type InputState = "empty" | "draft" | "dialog";

export function createStateReporter(d: { post(body: object): Promise<void> }): {
  input(text: string): void;
  session(status: string, waitingFor?: string): void;
  rehello(): void;
} {
  let boxText = "";
  let status: string | undefined;
  let waitingFor: string | undefined;
  let postedInput: InputState | undefined;
  let postedSession: string | undefined;

  const send = (body: object, onOk: () => void) => {
    try {
      void d.post(body).then(onOk, () => {});
    } catch {
      /* a post failure is swallowed */
    }
  };
  const inputState = (): InputState => (status === "waiting" ? "dialog" : boxText.length > 0 ? "draft" : "empty");
  const flush = () => {
    const state = inputState();
    if (state !== postedInput) send({ kind: "input", state }, () => (postedInput = state));
    if (status !== undefined) {
      const key = status + "|" + (waitingFor ?? "");
      if (key !== postedSession) send({ kind: "session", status, ...(waitingFor ? { waitingFor } : {}) }, () => (postedSession = key));
    }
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
      postedInput = undefined;
      postedSession = undefined;
      flush();
    },
  };
}
