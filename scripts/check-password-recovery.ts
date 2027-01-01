// node --import tsx scripts/check-password-recovery.ts
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function main() {
  const dataDir = mkdtempSync(join(tmpdir(), "tacos-password-recovery-"));
  process.env.TACOS_DATA_DIR = dataDir;
  process.env.TACOS_SEED_DEMO = "1";
  try {
    const { getDb, verifyPasswordAsync } = await import("../src/db/client");
    const { createSession, signIn } = await import("../src/lib/auth");
    const { listSiteMembers, setMemberPassword } = await import("../src/lib/admin");
    const db = getDb().$client;
    try {
      const members = await listSiteMembers();
      const alex = members.find((user) => user.username === "alex")!;
      const sam = members.find((user) => user.username === "sam")!;
      const now = new Date().toISOString();
      const newPassword = "synthetic recovery fixture only";
      const passwordRow = () => db.prepare("SELECT password_hash AS hash FROM users WHERE id=?").get(alex.id) as { hash: string };
      const count = (table: "sessions" | "device_accounts" | "runner_tokens", id: string) =>
        (db.prepare(`SELECT count(*) as n FROM ${table} WHERE user_id=?`).get(id) as { n: number }).n;
      for (const member of [alex, sam]) {
        await createSession(member.id);
        db.prepare("INSERT INTO device_accounts(device_id,user_id,created_at,verified_at) VALUES(?,?,?,?)")
          .run("fixture-device", member.id, now, now);
        db.prepare("INSERT INTO runner_tokens(token_hash,user_id,created_at) VALUES(?,?,?)")
          .run("synthetic-runner-" + member.username, member.id, now);
      }
      for (let index = 0; index < 5; index++) {
        db.prepare("INSERT INTO login_attempts(id,username,created_at) VALUES(?,?,?)")
          .run("fixture-attempt-" + index, alex.username, now);
      }
      assert.ok(await verifyPasswordAsync("password123", passwordRow().hash));
      await assert.rejects(signIn(alex.username, "password123"), /Too many sign-in attempts/);
      await assert.rejects(setMemberPassword(alex.id, "short"), /at least 8/);
      assert.equal(count("sessions", alex.id), 1);

      // Verify rollback on a mid-reset error instead of deleting the first record
      // and leaving a partially changed account.
      db.exec("CREATE TRIGGER qa_abort_reset BEFORE DELETE ON runner_tokens BEGIN SELECT RAISE(ABORT, 'synthetic reset rollback'); END;");
      await assert.rejects(setMemberPassword(alex.id, newPassword), /synthetic reset rollback/);
      assert.equal(count("sessions", alex.id), 1);
      assert.equal(count("device_accounts", alex.id), 1);
      assert.ok(await verifyPasswordAsync("password123", passwordRow().hash));
      db.exec("DROP TRIGGER qa_abort_reset");

      await setMemberPassword(alex.id, newPassword);
      for (const table of ["sessions", "device_accounts", "runner_tokens"] as const) {
        assert.equal(count(table, alex.id), 0);
        assert.equal(count(table, sam.id), 1);
      }
      assert.equal((await signIn(alex.username, newPassword)).id, alex.id);
      await assert.rejects(signIn(alex.username, "password123"), /Invalid username or password/);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
  console.log("PASS admin-backed recovery; transaction rollback, resets lockout, revokes only target credentials");
}

void main();
