// Only the isolated Unix socket created and removed by verify.mjs is
// eligible for this fixture. No mailbox is connected or message sent.
import { strict as assert } from "node:assert";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { basename, join, isAbsolute } from "node:path";
import { readFileSync } from "node:fs";

export async function outcomeJourney({ root, fixture, orgId, app, crmHeaders, tool, log }) {
  assert.ok(isAbsolute(fixture) && /^scalar-lab-[a-zA-Z0-9]+$/.test(basename(fixture)));
  assert.equal(readFileSync(join(fixture, "data", "PG_VERSION"), "utf8").trim(), "17");
  const { Client } = createRequire(join(root, "package.json"))("pg");
  const db = new Client({ host: fixture, port: 54213, database: "postgres", user: "scalar" });
  await db.connect();
  const campaign = randomUUID(),
    mailbox = randomUUID();
  try {
    const who = await db.query(
      'SELECT "workspaceId" AS id FROM admetos_workspaces WHERE "orgId"=$1 AND "endedAt" IS NULL',
      [orgId],
    );
    assert.equal(who.rowCount, 1);
    const owner = who.rows[0].id;
    await db.query("BEGIN");
    await db.query(
      `INSERT INTO campaigns(id,"userId",name,status,"updatedAt") VALUES($1,$2,'Design partners','PAUSED',now())`,
      [campaign, owner],
    );
    await db.query(
      `INSERT INTO scalar_outreach_mailboxes(id,"userId",email,status,provider,credentials,"lastSyncedAt","updatedAt")
      VALUES($1,$2,'research@northwind.test','PAUSED','GMAIL','synthetic',now(),now())`,
      [mailbox, owner],
    );
    await db.query(
      `INSERT INTO scalar_inbox_windows ("mailboxId",since,through) VALUES($1,now()-interval '100 days',now())`,
      [mailbox],
    );
    await db.query(
      `INSERT INTO contacts (id,"userId",email,"updatedAt")
      SELECT $1||'-c'||i,$2,'manager'||i||'@buyer'||((i+1)/2)||'.test',now() FROM generate_series(1,60) i`,
      [campaign, owner],
    );
    await db.query(
      `INSERT INTO campaign_enrollments (id,"userId","contactId","campaignId","updatedAt")
      SELECT $1||'-e'||i,$2,$1||'-c'||i,$1,now() FROM generate_series(1,60) i`,
      [campaign, owner],
    );
    await db.query(
      `INSERT INTO outbound_emails
         (id,"userId","contactId","campaignId","enrollmentId","mailboxId",kind,status,"sentAt","toAddr",subject,body,"providerMessageId","updatedAt")
        SELECT $1||'-s'||i,$2,$1||'-c'||i,$1,$1||'-e'||i,$3,'COLD','SENT',
          now()-interval '1 day'*CASE WHEN i>56 THEN 2 ELSE 65-i%36 END,
          'manager'||i||'@buyer'||((i+1)/2)||'.test','Private subject','Private body',
          CASE WHEN i IN (12,13) THEN NULL ELSE '<'||i||'@sender.test>' END,now()
        FROM generate_series(1,60) i`,
      [campaign, owner, mailbox],
    );
    await db.query(
      `INSERT INTO scalar_outreach_messages
         (id,"userId","contactId","mailboxId",direction,"receivedAt","fromAddr","providerMessageId","inReplyTo",intent,"handledAt")
        SELECT $1||'-r'||i,$2,$1||'-c'||i,$3,'INBOUND',now()-interval '1 day'*(64-i),
          'manager'||i||'@buyer'||((i+1)/2)||'.test','<'||i||'@buyer.test>',
          CASE WHEN i=11 THEN NULL ELSE '<'||i||'@sender.test>' END,
          CASE WHEN i<=5 THEN 'interested' WHEN i=6 THEN 'question' WHEN i=7 THEN 'objection'
               WHEN i=8 THEN 'unsubscribe' WHEN i=9 THEN 'auto_reply' WHEN i=10 THEN 'bounce' ELSE 'question' END,now()
        FROM generate_series(1,11) i`,
      [campaign, owner, mailbox],
    );
    await db.query("COMMIT");
    const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
    const query = {
      campaignId: campaign,
      from: day(89),
      through: day(0),
      scenario: { planned: 200, goal: 20, comparable: true },
    };
    const agent = await tool("sales_campaign_outcomes", query);
    const post = async (path, data) =>
      app.call("/api/numbers/" + path, { method: "POST", headers: crmHeaders, body: JSON.stringify(data) });
    const response = await post("outcomes", query);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const human = await response.json();
    assert.deepEqual({ ...agent, asOf: null }, { ...human, asOf: null });
    assert.deepEqual(
      [human.mature, human.pending, human.wins, human.unknown, human.interested, human.optOut],
      [56, 4, 8, 3, 5, 1],
    );
    assert.ok(human.statistics.forecast.minimum.atLeastGoal < human.statistics.forecast.maximum.atLeastGoal);
    assert.doesNotMatch(JSON.stringify(human), /@buyer|Private|sender\.test/);
    const option = await post("options", { kind: "campaign", term: "Design partners" });
    assert.equal((await option.json()).items[0].id, campaign);
    const before = await app.call("/api/numbers?campaignId=" + campaign, { headers: crmHeaders });
    assert.equal(before.status, 200);
    assert.equal((await before.json()).usage.scope, "workspace");
    const period = { from: day(69), to: day(20), horizonDays: 14 };
    const reportPath =
      "/api/analytics?" + new URLSearchParams({ ...period, workspaceId: "org_other", userId: "other" });
    const unauthorized = await app.call(reportPath, {});
    assert.equal(unauthorized.status, 401);
    assert.match(unauthorized.headers.get("cache-control"), /no-store/);
    assert.equal(
      (await app.call(reportPath, { headers: { ...crmHeaders, "x-scalar-view": "old" } })).status,
      403,
    );
    assert.equal((await app.call(reportPath + "&from=" + period.from, { headers: crmHeaders })).status, 400);
    const reading = await app.call(reportPath, { headers: crmHeaders });
    assert.equal(reading.status, 200);
    assert.match(reading.headers.get("cache-control"), /no-store/);
    const full = await reading.json();
    assert.ok(full.workspaceName);
    const raw = await tool("sales_analytics", period);
    const detail = await tool("sales_analytics", { ...period, detail: true });
    assert.deepEqual(raw.metrics, Object.fromEntries(full.metrics.map((m) => [m.id, [m.value, m.previous]])));
    assert.deepEqual(detail.cohort, full.cohort);
    assert.deepEqual(detail.spend, full.spend);
    assert.deepEqual(detail.channels, full.channels);
    assert.deepEqual([raw.cohort.mature, raw.cohort.unknown, raw.cohort.replies], [56, 3, 8]);
    assert.equal(raw.cohort.possible.maximum, 11);
    assert.equal(raw.days, undefined);
    assert.doesNotMatch(JSON.stringify(raw), /@|Private|Northwind|manager|org_/i);
    const bytes = (o) => Buffer.byteLength(JSON.stringify(o));
    assert.ok(bytes(raw) < bytes(full) / 4);
    log("workspace-analytics", {
      current: raw.metrics.sent[0],
      mature: raw.cohort.mature,
      agreed: true,
      detail: bytes(detail),
      compact: bytes(raw),
      full: bytes(full),
      private: true,
    });
    let live = false;
    if (process.env.SCALAR_LAB_CHROMIUM) {
      const ui = spawn(process.execPath, [join(root, "scripts/admetos-lab/outcomes-browser.mjs")], {
        env: {
          PATH: process.env.PATH,
          HOME: fixture,
          TMPDIR: fixture,
          SCALAR_LAB_CHROMIUM: process.env.SCALAR_LAB_CHROMIUM,
          SCALAR_LAB_PLAYWRIGHT: process.env.SCALAR_LAB_PLAYWRIGHT,
          SCALAR_LAB_SCREENS: process.env.SCALAR_LAB_SCREENS,
        },
        stdio: ["pipe", "inherit", "inherit", "ipc"],
      });
      const end = once(ui, "exit");
      let failure;
      ui.once("message", async (message) => {
        try {
          assert.equal(message, "next-reply");
          await db.query(
            `INSERT INTO scalar_outreach_messages
            (id,"userId","contactId","mailboxId",direction,"receivedAt","fromAddr","providerMessageId","inReplyTo",intent,"handledAt")
            VALUES ($1||'-r14',$2,$1||'-c14',$3,'INBOUND',now()-interval '50 days','manager14@buyer7.test','<14@buyer.test>','<14@sender.test>','question',now())`,
            [campaign, owner, mailbox],
          );
          await db.query("SELECT pg_notify('scalar_sales_changed',$1)", [
            createHash("sha256")
              .update("scalar:live:" + owner)
              .digest("hex"),
          ]);
          live = true;
        } catch (error) {
          failure = error;
        }
      });
      ui.stdin.end(JSON.stringify({ origin: app.app, session: crmHeaders.cookie, campaign, period }));
      const [code] = await end;
      if (failure) throw failure;
      assert.equal(code, 0);
      assert.ok(live);
    }
    log("outcomes", {
      mature: human.mature,
      waiting: human.pending,
      unknown: human.unknown,
      wins: human.wins,
      sameProjection: true,
      live,
      bytes: Buffer.byteLength(JSON.stringify(agent)),
    });
    // Restore the original campaign and CRM population for the other legs.
    await db.query('DELETE FROM contacts WHERE "userId"=$1 AND id=ANY($2::text[])', [
      owner,
      Array.from({ length: 60 }, (_, i) => campaign + "-c" + (i + 1)),
    ]);
    await db.query('DELETE FROM campaigns WHERE "userId"=$1 AND id=$2', [owner, campaign]);
    await db.query('DELETE FROM scalar_outreach_mailboxes WHERE "userId"=$1 AND id=$2', [owner, mailbox]);
  } finally {
    await db.end();
  }
}
