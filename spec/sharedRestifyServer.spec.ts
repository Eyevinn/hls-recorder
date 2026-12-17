import { HLSRecorder, IRecorderOptions } from "..";

/**
 * Minimal stand-in for the `restify` module. The real restify (v8) cannot be
 * loaded under modern Node, and these tests only need to observe how often the
 * recorder creates a server and binds a port - not real HTTP behaviour. The
 * public setRestifyServer(restify) API takes the module as an argument, so a
 * stub is all that is required.
 */
function makeMockRestify() {
  const server = {
    name: "mock-restify",
    url: "http://localhost",
    useCalls: 0,
    getCalls: [] as string[],
    listenCalls: [] as number[],
    closeCalls: 0,
    use() {
      this.useCalls++;
    },
    get(path: string, _handler: any) {
      this.getCalls.push(path);
    },
    listen(port: number, cb?: () => void) {
      this.listenCalls.push(port);
      if (cb) cb();
    },
    close() {
      this.closeCalls++;
    },
  };
  return {
    createServerCalls: 0,
    server,
    createServer() {
      this.createServerCalls++;
      return server;
    },
    plugins: {
      queryParser: () => ({}),
    },
  };
}

describe("HLSRecorder shared restify server (#64)", () => {
  // The singleton holder lives at module scope and is intentionally not reset
  // between tests (reference-counted teardown is #66). All assertions therefore
  // live in a single test so they are independent of spec execution order.
  it("creates one server shared across instances and binds a port only once", () => {
    const restify = makeMockRestify();
    const opts: IRecorderOptions = {};
    const recorderA = new HLSRecorder("http://localhost/live/master.m3u8", opts);
    const recorderB = new HLSRecorder("http://localhost/live/master.m3u8", opts);

    recorderA.setRestifyServer(restify);
    recorderB.setRestifyServer(restify);

    // Only the first caller creates the underlying server + query-parser plugin.
    expect(restify.createServerCalls).toBe(1);
    expect(restify.server.useCalls).toBe(1);

    // Both instances reference the exact same shared server object.
    expect((recorderA as any).server).toBe(restify.server);
    expect((recorderB as any).server).toBe(restify.server);

    const PORT = 1377;
    recorderA.listen(PORT);
    recorderB.listen(PORT);

    // The underlying server.listen runs at most once for the shared port...
    expect(restify.server.listenCalls.length).toBe(1);
    expect(restify.server.listenCalls[0]).toBe(PORT);

    // ...yet both instances are still marked as served.
    expect((recorderA as any).serverStarted).toBe(true);
    expect((recorderB as any).serverStarted).toBe(true);
  });
});
