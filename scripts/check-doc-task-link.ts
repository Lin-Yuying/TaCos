import assert from "node:assert/strict";
import { taskIdFromLink } from "../src/lib/editor/task-link";
import { entityFromHref, entityHref } from "../src/lib/ui/entity-actions";

const workspace = "work-one";
const id = "00000000-0000-4000-8000-000000000002";
const origin = "http://127.0.0.1:3000";
const href = entityHref(workspace, { kind: "task", id });

assert.equal(taskIdFromLink(href, workspace, origin), id);
assert.equal(taskIdFromLink(origin + href, workspace, origin), id);
for (const other of [
  "https://example.com" + href,
  "http://localhost:3000" + href,
  href.replace(workspace, "work-two"),
  href + "&issue=other",
  href + "&comment=other",
  href + "#elsewhere",
  href.replace(id, "not%20an%20id"),
  "javascript:alert(1)",
  "/work-one/docs/example",
  "//127.0.0.1:3000" + href,
]) assert.equal(taskIdFromLink(other, workspace, origin), null, other);
const publicOrigin = "https://tacos.example.test";
for (const kind of ["task", "project", "document"] as const) {
  const path = entityHref(workspace, { kind, id });
  assert.deepEqual(entityFromHref(path, workspace, origin), { kind, id });
  assert.deepEqual(entityFromHref(origin + path, workspace, origin), { kind, id });
  assert.deepEqual(entityFromHref(publicOrigin + path, workspace, origin, publicOrigin), { kind, id });
  assert.equal(entityFromHref(publicOrigin + path, workspace, origin), null);
  assert.equal(entityFromHref(origin + path.replace(workspace, "other"), workspace, origin), null);
  assert.equal(entityFromHref(origin + path + "#extra", workspace, origin), null);
  assert.equal(entityFromHref(path.replace(id, id + "%2fother"), workspace, origin), null);
  assert.equal(entityFromHref("//127.0.0.1:3000" + path, workspace, origin), null);
}
console.log("check-doc-task-link: ok");
