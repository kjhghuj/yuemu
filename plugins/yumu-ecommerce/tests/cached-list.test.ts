import assert from "node:assert/strict";
import { test } from "node:test";
import { createCachedList } from "../src/lib/cached-list";

test("校验轮询保留上次列表，网络恢复后更新，失效后不复用", async () => {
    let status = "checking";
    const cache = createCachedList(async () => {
        if (!status) throw new Error("offline");
        return [status];
    }, 60_000);
    await cache.read();
    status = "";
    const request = cache.read(true, true);
    assert.deepEqual(cache.snapshot("asset")?.value, ["checking"]);
    await assert.rejects(request, /offline/);
    assert.equal(cache.snapshot("asset")?.loading, false);
    assert.deepEqual(cache.snapshot("asset")?.value, ["checking"]);
    status = "ready";
    await cache.read(true, true);
    assert.deepEqual(cache.snapshot("asset")?.value, ["ready"]);
    cache.invalidate();
    status = "";
    await assert.rejects(cache.read(true, true), /offline/);
    assert.equal(cache.snapshot("asset")?.value, undefined);
});
