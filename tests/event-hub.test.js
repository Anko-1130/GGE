import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { EventHub } from "../server/event-hub.js";

function createClient({ failListen = false } = {}) {
  const client = new EventEmitter();
  client.queries = [];
  client.releases = [];
  client.query = async sql => {
    client.queries.push(sql);
    if (failListen && sql === "LISTEN gge_events") throw new Error("listen failed");
    return { rows: [] };
  };
  client.release = destroy => client.releases.push(destroy);
  return client;
}

test("realtime listener is assigned only after LISTEN succeeds and can retry after failure", async () => {
  const failed = createClient({ failListen: true });
  const ready = createClient();
  const clients = [failed, ready];
  const hub = new EventHub();
  const pool = { connect: async () => clients.shift() };

  await assert.rejects(hub.connect(pool), /listen failed/);
  assert.equal(hub.listener, null);
  assert.deepEqual(failed.releases, [true]);

  await hub.connect(pool);
  assert.equal(hub.listener, ready);
  assert.deepEqual(ready.queries, ["LISTEN gge_events"]);

  await hub.close();
  assert.equal(hub.listener, null);
  assert.deepEqual(ready.queries, ["LISTEN gge_events", "UNLISTEN gge_events"]);
  assert.deepEqual(ready.releases, [undefined]);
});

test("realtime events are scoped by owner and optional project", async () => {
  const hub = new EventHub();
  const responseA = new EventEmitter();
  const responseB = new EventEmitter();
  for (const response of [responseA, responseB]) {
    response.destroyed = false;
    response.writableEnded = false;
    response.output = "";
    response.write = value => { response.output += value; return true; };
    response.end = () => { response.writableEnded = true; response.emit("close"); };
  }

  hub.subscribe(responseA, "owner-a", "project-a");
  hub.subscribe(responseB, "owner-b", "project-b");
  await hub.publish({ type: "project.updated", ownerId: "owner-a", projectId: "project-a" });
  await hub.publish({ type: "project.updated", ownerId: "owner-a", projectId: "project-b" });

  assert.match(responseA.output, /event: project.updated/);
  assert.doesNotMatch(responseB.output, /event: project.updated/);
  await hub.close();
});


test("a broken PostgreSQL listener client is released as destroyed exactly once", async () => {
  const client = createClient();
  const hub = new EventHub();
  const pool = { connect: async () => client };
  await hub.connect(pool);
  client.emit("error", new Error("connection lost"));

  assert.equal(hub.listener, null);
  assert.deepEqual(client.releases, [true]);
  await hub.close();
  assert.deepEqual(client.releases, [true]);
});

test("slow realtime subscribers are removed when their response buffer exceeds the limit", async () => {
  const hub = new EventHub();
  const response = new EventEmitter();
  response.destroyed = false;
  response.writableEnded = false;
  response.writableLength = 1024 * 1024 + 1;
  response.output = "";
  response.write = value => { response.output += value; return true; };
  response.destroy = error => {
    response.destroyed = true;
    response.destroyError = error;
    response.emit("close");
  };
  response.end = () => { response.writableEnded = true; response.emit("close"); };

  hub.subscribe(response, "owner-a");
  await hub.publish({ type: "job.updated", ownerId: "owner-a" });
  assert.equal(response.destroyed, true);
  assert.match(response.destroyError.message, /1 MiB backpressure limit/);
  assert.equal(hub.clients.size, 0);
  await hub.close();
});
