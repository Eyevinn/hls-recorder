import { HLSRecorder } from "..";

/**
 * Minimal stand-in for the `restify` module. The real restify (v8) cannot be
 * loaded under modern Node, and these tests only need to observe how often the
 * recorder creates a server and binds a port - not real HTTP behaviour. The
 * public setRestifyServer(restify) API takes the module as an argument, so a
 * stub is all that is required.
 *
 * `get` also records each route's handler by path so the #65 routing assertions
 * can invoke a handler directly and observe which recorder answered.
 */
function makeMockRestify() {
  const server = {
    name: "mock-restify",
    url: "http://localhost",
    useCalls: 0,
    getCalls: [] as string[],
    getHandlers: {} as { [path: string]: any },
    listenCalls: [] as number[],
    closeCalls: 0,
    use() {
      this.useCalls++;
    },
    get(path: string, handler: any) {
      this.getCalls.push(path);
      this.getHandlers[path] = handler;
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

/**
 * Minimal response stub capturing whatever a manifest handler sends back, so a
 * test can read the status/body a route produced.
 */
function makeMockRes() {
  return {
    status: 0 as number,
    body: "" as string,
    headers: null as any,
    sendRaw(status: number, buf: Buffer, headers: any) {
      this.status = status;
      this.body = buf.toString("utf8");
      this.headers = headers;
    },
    send(status: number) {
      this.status = status;
    },
  };
}

const noop = () => {};

const masterReq = (channelId: string | null) => ({
  params: channelId === null ? { file: "master.m3u8" } : { channelId, file: "master.m3u8" },
  query: {} as any,
  url: channelId === null ? "/live/master.m3u8" : `/channels/${channelId}/master.m3u8`,
});

describe("HLSRecorder shared restify server (#64, #65)", () => {
  // The singleton holder lives at module scope and is intentionally not reset between tests
  // (reference-counted teardown is #66). This is also the only spec in the suite that creates
  // the shared server, so it is always the first/only creator regardless of the randomised
  // spec order. All assertions therefore live in a single test and the recorders it registers
  // are unregistered at the end so the shared registry is left empty.
  it("shares one server, binds a port once, and routes requests to the owning recorder", async () => {
    const restify = makeMockRestify();

    // --- #64: a single shared server across instances, bound to a port at most once ---
    const recorderA = new HLSRecorder("http://localhost/live/master.m3u8", {});
    const recorderB = new HLSRecorder("http://localhost/live/master.m3u8", {});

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

    // The route handlers are attached exactly once on the shared server, not once per instance.
    const server = restify.server;
    expect(server.getCalls.filter((p) => p === "/channels/:channelId/:file").length).toBe(1);
    expect(server.getCalls.filter((p) => p === "/live/:file").length).toBe(1);

    // --- #65: per-instance dispatch by channelId with no cross-talk ---
    const recorderC = new HLSRecorder("http://localhost/live/master.m3u8", { channelId: "ce65-chanA" });
    const recorderD = new HLSRecorder("http://localhost/live/master.m3u8", { channelId: "ce65-chanB" });
    // Distinct per-instance state - the master manifest is returned verbatim by the handler,
    // so it cleanly reveals which recorder answered.
    (recorderC as any).masterManifest = "MASTER-C";
    (recorderD as any).masterManifest = "MASTER-D";

    recorderC.setRestifyServer(restify);
    recorderD.setRestifyServer(restify);

    // Still one server, still one set of route handlers (registered by recorderA above).
    expect(restify.createServerCalls).toBe(1);
    expect((recorderC as any).server).toBe(server);
    expect((recorderD as any).server).toBe(server);

    const channelHandler = server.getHandlers["/channels/:channelId/:file"];
    const liveHandler = server.getHandlers["/live/:file"];

    // Channel A -> recorder C; channel B -> recorder D. No cross-talk.
    const resC = makeMockRes();
    await channelHandler(masterReq("ce65-chanA"), resC, noop);
    expect(resC.status).toBe(200);
    expect(resC.body).toBe("MASTER-C");

    const resD = makeMockRes();
    await channelHandler(masterReq("ce65-chanB"), resD, noop);
    expect(resD.status).toBe(200);
    expect(resD.body).toBe("MASTER-D");

    // With multiple recorders registered, the channel-agnostic /live route is ambiguous (400).
    const resAmbiguous = makeMockRes();
    await liveHandler(masterReq(null), resAmbiguous, noop);
    expect(resAmbiguous.status).toBe(400);

    // An unknown channel while multiple recorders are registered is a 404.
    const resUnknown = makeMockRes();
    await channelHandler(masterReq("ce65-nope"), resUnknown, noop);
    expect(resUnknown.status).toBe(404);

    // --- #65: single-recorder behaviour is unchanged ---
    // Unregister everyone except recorder C, leaving it as the sole registered instance.
    recorderA.unregister();
    recorderB.unregister();
    recorderD.unregister();

    // /live resolves to the sole recorder (the original single-recorder behaviour).
    const resLive = makeMockRes();
    await liveHandler(masterReq(null), resLive, noop);
    expect(resLive.status).toBe(200);
    expect(resLive.body).toBe("MASTER-C");

    // A channel-scoped request now falls back to the sole recorder regardless of the channelId
    // in the path, exactly as a lone recorder answered before the registry existed.
    const resFallback = makeMockRes();
    await channelHandler(masterReq("anything-at-all"), resFallback, noop);
    expect(resFallback.status).toBe(200);
    expect(resFallback.body).toBe("MASTER-C");

    // Leave the shared registry empty for any other spec.
    recorderC.unregister();
  });
});

describe("HLSRecorder shared restify server reference-counted stop (#66)", () => {
  // These assertions read closeCalls off the ACTUAL shared server object captured from an
  // instance, not off a per-test mock, so they hold regardless of whether a prior spec left
  // the module-level singleton populated (it may be reused). The final assertions prove the
  // singleton is reset once the last recorder stops, which also leaves state clean for any
  // spec that runs afterwards under the randomised order.
  const uri = "http://localhost/live/master.m3u8";
  const PORT = 1466;

  it("keeps the server up for the others and only closes it for the last recorder", async () => {
    const restify = makeMockRestify();

    const recorderA = new HLSRecorder(uri, { channelId: "ce66-a" });
    const recorderB = new HLSRecorder(uri, { channelId: "ce66-b" });
    recorderA.setRestifyServer(restify);
    recorderB.setRestifyServer(restify);

    // The real shared server both instances use (may be reused from a prior spec's singleton).
    const sharedServer = (recorderA as any).server;
    expect((recorderB as any).server).toBe(sharedServer);

    recorderA.listen(PORT);
    recorderB.listen(PORT);
    expect((recorderA as any).serverStarted).toBe(true);
    expect((recorderB as any).serverStarted).toBe(true);

    const channelHandler = sharedServer.getHandlers["/channels/:channelId/:file"];
    (recorderA as any).masterManifest = "MASTER-A";
    (recorderB as any).masterManifest = "MASTER-B";

    // --- Stopping one of two recorders must NOT close the shared server ---
    const closesBefore = sharedServer.closeCalls;
    await recorderA.stop();

    expect(sharedServer.closeCalls).toBe(closesBefore); // server NOT closed
    expect((recorderA as any).serverStarted).toBe(false); // this instance stood down

    // recorderB is still being served: its channel still resolves through the live server.
    const resB = makeMockRes();
    await channelHandler(masterReq("ce66-b"), resB, noop);
    expect(resB.status).toBe(200);
    expect(resB.body).toBe("MASTER-B");

    // recorderA's channel no longer resolves (it was unregistered). With recorderB the sole
    // remaining recorder, the registry falls back to it rather than answering as recorderA.
    const resGoneA = makeMockRes();
    await channelHandler(masterReq("ce66-a"), resGoneA, noop);
    expect(resGoneA.body).toBe("MASTER-B");

    // --- Stopping the LAST recorder closes the shared server ---
    await recorderB.stop();
    expect(sharedServer.closeCalls).toBe(closesBefore + 1); // server closed exactly once more
    expect((recorderB as any).serverStarted).toBe(false);

    // --- Singleton was reset: a fresh setRestifyServer builds a brand-new server ---
    const restify2 = makeMockRestify();
    const recorderC = new HLSRecorder(uri, {});
    recorderC.setRestifyServer(restify2);
    // If the singleton had NOT been reset, the stale server would be reused and this would be 0.
    expect(restify2.createServerCalls).toBe(1);
    expect((recorderC as any).server).toBe(restify2.server);
    // Routes are attached once on the fresh server (the routes-registered guard reset cleanly).
    expect(restify2.server.getCalls.filter((p) => p === "/live/:file").length).toBe(1);

    // --- Single-recorder stop() closes the server exactly as before ---
    const closesC = restify2.server.closeCalls;
    recorderC.listen(PORT);
    expect((recorderC as any).serverStarted).toBe(true);
    await recorderC.stop();
    expect(restify2.server.closeCalls).toBe(closesC + 1);
    expect((recorderC as any).serverStarted).toBe(false);
    // recorderC.stop() was the last recorder, so the singleton is reset again - state left clean.
  });
});
