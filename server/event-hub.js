export class EventHub {
  constructor() { this.clients = new Set(); this.listener = null; }

  async connect(pool) {
    if (this.listener) return;
    const client = await pool.connect();
    let released = false;
    const releaseClient = destroy => {
      if (released) return;
      released = true;
      client.release(destroy);
    };
    try {
      await client.query("LISTEN gge_events");
    } catch (error) {
      // Do not publish a half-initialized listener; future calls may retry.
      releaseClient(true);
      throw error;
    }
    this.listener = client;
    client.on("notification", message => {
      if (message.channel !== "gge_events") return;
      try { this.#dispatch(JSON.parse(message.payload)); }
      catch (error) { console.error("GGE ignored an invalid realtime event:", error); }
    });
    client.on("error", error => {
      if (this.listener === client) this.listener = null;
      // A broken checked-out pg client must be destroyed, not returned to the
      // pool as reusable. The release guard prevents double-release on close.
      releaseClient(true);
      for (const subscriber of this.clients) {
        try { subscriber.response.destroy(error); } catch {}
      }
      this.clients.clear();
    });
    client.__ggeRelease = releaseClient;
  }

  async publish(event, pool = null) {
    if (pool) await pool.query("SELECT pg_notify('gge_events',$1)", [JSON.stringify(event)]);
    else this.#dispatch(event);
  }

  subscribe(response, ownerId, projectId = null) {
    const subscriber = { response, ownerId, projectId };
    this.clients.add(subscriber);
    response.write("event: connected\\ndata: {}\\n\\n");
    const heartbeat = setInterval(() => {
      if (!response.destroyed && !response.writableEnded) response.write(": keep-alive\\n\\n");
    }, 25000);
    response.on("close", () => { clearInterval(heartbeat); this.clients.delete(subscriber); });
  }

  #dispatch(event) {
    for (const subscriber of this.clients) {
      if (event.ownerId !== subscriber.ownerId) continue;
      if (subscriber.projectId && event.projectId && subscriber.projectId !== event.projectId) continue;
      if (subscriber.response.destroyed || subscriber.response.writableEnded) {
        this.clients.delete(subscriber);
        continue;
      }
      // Slow EventSource clients must not create an unbounded server-side
      // response queue while jobs continue publishing progress updates.
      if (Number(subscriber.response.writableLength) > 1024 * 1024) {
        this.clients.delete(subscriber);
        subscriber.response.destroy(new Error("GGE realtime subscriber exceeded the 1 MiB backpressure limit."));
        continue;
      }
      const type = String(event.type ?? "message").replace(/[^a-zA-Z0-9._-]/g, "");
      try {
        subscriber.response.write("event: " + type + "\\ndata: " + JSON.stringify(event) + "\\n\\n");
      } catch (error) {
        this.clients.delete(subscriber);
        try { subscriber.response.destroy(error); } catch {}
      }
    }
  }

  async close() {
    for (const subscriber of this.clients) subscriber.response.end();
    this.clients.clear();
    if (this.listener) {
      const listener = this.listener;
      this.listener = null;
      try { await listener.query("UNLISTEN gge_events"); }
      catch { /* the connection may already be broken */ }
      finally {
        if (listener.__ggeRelease) listener.__ggeRelease(false);
        else listener.release();
      }
    }
  }
}
