import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { asAnon, asUser, createDatabase, errorOf, one, type Db } from "./harness.mts";
import { seedTenants, type Tenants } from "./fixtures.mts";

let db: Db;
let t: Tenants;

const take = (userId: string, limit: number) =>
  asUser(db, userId, (tx) => one<{ left: number }>(tx, `SELECT public.ai_take_turn($1) AS left`, [limit])).then((r) => r!.left);

before(async () => {
  db = await createDatabase();
  t = await seedTenants(db);
});
after(async () => {
  await db.close();
});

describe("7AI's daily questions", () => {
  it("counts each person's questions and stops at the limit", async () => {
    assert.equal(await take(t.users.studentA, 3), 2);
    assert.equal(await take(t.users.studentA, 3), 1);
    assert.equal(await take(t.users.studentA, 3), 0);
    assert.equal(await take(t.users.studentA, 3), -1);
    assert.equal(await take(t.users.studentA, 3), -1);
    // Somebody else's count is their own.
    assert.equal(await take(t.users.teacherA, 3), 2);
  });

  it("keeps only today's count and drops a person's earlier days", async () => {
    await db.query(`INSERT INTO app.ai_usage (user_id, day, requests) VALUES ($1, '2020-01-01', 5)`, [t.users.adminA]);
    assert.equal(await take(t.users.adminA, 10), 9);
    const days = await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM app.ai_usage WHERE user_id = $1`, [t.users.adminA]);
    assert.equal(days!.n, 1);
  });

  it("is closed to visitors who are not signed in, and the count to everybody", async () => {
    assert.match((await errorOf(() => asAnon(db, (tx) => tx.query(`SELECT public.ai_take_turn(10)`)))) ?? "", /permission denied/);
    assert.match(
      (await errorOf(() => asUser(db, t.users.studentA, (tx) => tx.query(`SELECT * FROM app.ai_usage`)))) ?? "",
      /permission denied/
    );
    assert.match(
      (await errorOf(() => asUser(db, t.users.studentA, (tx) => tx.query(`UPDATE app.ai_usage SET requests = 0`)))) ?? "",
      /permission denied/
    );
  });

  it("refuses a limit below one", async () => {
    assert.equal(await take(t.users.studentA, 0), -1);
  });
});
