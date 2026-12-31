import { reportFault, type PluginControlMode } from "@squadrant/shared";
import { createPluginRegistry, type PluginRegistry, type PluginRegistryDeps } from "./registry.js";
import { startPluginControlServer } from "./http.js";
import { createToolSignals, type ToolSignalsDeps } from "./tools.js";

/** How often the daemon looks whether the modules that report their tools still answer. */
const TOOL_SWEEP_MS = 5_000;

export interface PluginControl {
  registry: PluginRegistry;
  /** A Claude session of this pane started: its module has to say hello. */
  expectHello(paneKey: string, project: string): void;
  /** Resolves once the socket is listening (or the listen failure is logged). */
  ready: Promise<void>;
  close(): Promise<void>;
}

/**
 * #1245: the registry plus its control socket. The registry is usable at once; the socket comes up
 * asynchronously. A listen failure is logged, not thrown: with no socket no module can say hello,
 * so every compact simply takes the typed path.
 */
export function createPluginControl(o: {
  socketPath: string;
  log: (line: string) => void;
  mode: () => PluginControlMode;
  threads?: PluginRegistryDeps["threads"];
  /** t104: what the module's tool signals drive. */
  tools?: Omit<ToolSignalsDeps, "on" | "log">;
}): PluginControl {
  const tools = o.tools && createToolSignals({ ...o.tools, log: o.log, on: () => o.mode() !== "off" });
  const registry = createPluginRegistry({ mode: o.mode, log: o.log, threads: o.threads, tools });
  const sweep = tools && setInterval(() => {
    try { tools.sweep(registry.isLive); }
    catch (error) { reportFault({ area: "plugin-control", what: "the tool marks of the sessions were not looked through", error }); }
  }, TOOL_SWEEP_MS).unref();
  const listening = startPluginControlServer({ socketPath: o.socketPath, registry, log: o.log }).then(
    (server) => {
      o.log(`plugin-control: listening on ${o.socketPath}`);
      return server;
    },
    (e: unknown) => {
      reportFault({ area: "plugin-control", what: "the control socket could not be opened", error: e, first: true });
      o.log(`plugin-control: cannot listen on ${o.socketPath} (${(e as Error).message}) — compacts run typed only`);
      return undefined;
    },
  );
  return {
    registry,
    expectHello: (paneKey, project) => tools?.expect(paneKey, project, registry.isLive),
    ready: listening.then(() => undefined),
    close: async () => {
      clearInterval(sweep);
      tools?.close();
      registry.close();
      await (await listening)?.close();
    },
  };
}
