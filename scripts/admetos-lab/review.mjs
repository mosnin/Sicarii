// Only the isolated Unix socket created and removed by verify.mjs is
// eligible for this fixture. Every sender is a paused local fixture.
import { strict as assert } from "node:assert";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { basename, join, isAbsolute } from "node:path";
import { readFileSync } from "node:fs";

export async function reviewJourney({ root, fixture, orgId, app, crmHeaders, tool, log }) {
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
    const prior = (
      await db.query(
        'SELECT "postalAddress","sendingPaused","sendingPausedReason","sendingPausedAt" FROM outreach_settings WHERE "userId"=$1',
        [owner],
      )
    ).rows[0];
    await db.query("BEGIN");
    await db.query(
      `INSERT INTO outreach_settings(id,"userId","postalAddress","sendingPaused","sendingPausedReason","updatedAt")
      VALUES($1,$2,'12 Market Street, New York, NY',true,'Review the next batch before resuming.',now())
      ON CONFLICT("userId") DO UPDATE SET "sendingPaused"=true,"sendingPausedReason"=EXCLUDED."sendingPausedReason","postalAddress"=EXCLUDED."postalAddress"`,
      [campaign, owner],
    );
    await db.query(
      `INSERT INTO scalar_outreach_mailboxes(id,"userId",email,status,provider,credentials,"lastSyncedAt","updatedAt","displayName")
      VALUES($1,$2,'alex@northwind.test','PAUSED','GMAIL','synthetic',now(),now(),'Alex Chen')`,
      [mailbox, owner],
    );
    const names = [
      "Avery Shah",
      "Ellis Park",
      "Jamie Blake",
      "Drew Patel",
      "Mika Nguyen",
      "Jules King",
      "Lena Hughes",
    ];
    const companies = [
      "Arbor Labs",
      "Atlas Marine",
      "Harbor Works",
      "Keel Consulting",
      "Fjord Studio",
      "Wheatley",
      "Northbank",
    ];
    const topics = [
      "Schedule for the Denver opening",
      "Coverage in Austin",
      "Visitor follow-up",
      "Renewal handoff",
      "Pilot for the design team",
      "Supplier onboarding",
      "April forecasting",
    ];
    await db.query(
      `INSERT INTO contacts(id,"userId",name,company,email,location,"emailStatus",title,"updatedAt")
      SELECT $1||'-c'||i,$2,($3::text[])[i],($4::text[])[i],'buyer'||i||'@factory.test','New York, United States','verified','Operations lead',now() FROM generate_series(1,7)i`,
      [campaign, owner, names, companies],
    );
    await db.query(
      `INSERT INTO outbound_emails(id,"userId","contactId","mailboxId",kind,status,"sentAt","toAddr",subject,body,"whyPicked","holdReasons","updatedAt")
      SELECT $1||'-d'||i,$2,$1||'-c'||i,$3,'MANUAL',
      (CASE WHEN i=4 THEN 'HELD' WHEN i=5 THEN 'MAYBE_SENT' WHEN i=6 THEN 'FAILED' WHEN i=7 THEN 'SENT' ELSE 'PENDING_APPROVAL' END)::"OutboundStatus",
      CASE WHEN i IN (5,7) THEN now()-interval '10 minutes' END,
      'buyer'||i||'@factory.test',($4::text[])[i], 'Hi '||split_part(($5::text[])[i],' ',1)||','||chr(10)||chr(10)||'Is Tuesday still a good day to review your regional rollout?'||chr(10)||chr(10)||'Alex',
      'The operations team asked about multi-site delivery at its last planning review.',
      CASE WHEN i=4 THEN '[{"code":"compliance_unknown","message":"Check the recipient country before approval."}]'::jsonb END,now()
      FROM generate_series(1,7)i`,
      [campaign, owner, mailbox, topics, names],
    );
    // A real repair item gives the queue panel a measurable wait.
    await db.query(
      `UPDATE outbound_emails SET "sentAt"=now()-interval '63 minutes',
      "createdAt"=now()-interval '70 minutes',"updatedAt"=now()-interval '17 minutes',
      "mirrorPending"=true WHERE id=$1 AND "userId"=$2`,
      [campaign + "-d7", owner],
    );
    await db.query("COMMIT");
    const id = campaign + "-d1";
    const agent = await tool("sales_outbox", { focus: id });
    assert.equal(agent.items[0].revision, 0);
    assert.doesNotMatch(JSON.stringify(agent), /factory\.test|review.*rollout|proof|Avery/);
    const post = async (path, body, headers = crmHeaders) =>
      app.call("/api/outreach/outbox/" + path, { method: "POST", headers, body: JSON.stringify(body) });
    const result = await post("review", { focus: id });
    assert.equal(result.status, 200);
    assert.match(result.headers.get("cache-control"), /no-store/);
    const draft = (await result.json()).page.rows[0];
    assert.equal(draft.status, "PENDING_APPROVAL");
    assert.match(draft.footer, /Market Street/);
    assert.equal((await post(id + "/approve", {})).status, 400);
    assert.equal((await post("approve-all", {})).status, 400);
    assert.equal(
      (await post(id + "/approve", { review: draft.review }, { ...crmHeaders, "x-scalar-view": "another" }))
        .status,
      403,
    );
    assert.equal((await post(campaign + "-d5/not-sent", { review: draft.review })).status, 400);
    let live = false;
    if (process.env.SCALAR_LAB_CHROMIUM) {
      const ui = spawn(process.execPath, [join(root, "scripts/admetos-lab/review-browser.mjs")], {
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
          assert.equal(message, "draft-edited");
          await db.query(
            `UPDATE outbound_emails SET subject='Denver opening dates', "updatedAt"=now(),
            "reviewRevision"="reviewRevision"+1 WHERE "userId"=$1 AND id=$2`,
            [owner, id],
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
      ui.stdin.end(JSON.stringify({ origin: app.app, session: crmHeaders.cookie, campaign }));
      const [code] = await end;
      if (failure) throw failure;
      assert.equal(code, 0);
      assert.ok(live);
    }
    if (live) {
      assert.equal((await post(id + "/approve", { review: draft.review })).status, 409);
      const decisions = await db.query(
        `SELECT action FROM scalar_mail_decisions d JOIN outbound_emails o ON d."emailId"=o.id WHERE o."userId"=$1 AND o."mailboxId"=$2 ORDER BY d."createdAt"`,
        [owner, mailbox],
      );
      assert.deepEqual(
        decisions.rows.map((d) => d.action),
        ["edit", "approve", "cancel", "not_sent"],
      );
    }
    log("outbox review", { live, scope: true, proof: true, bytes: Buffer.byteLength(JSON.stringify(agent)) });
    await db.query('DELETE FROM contacts WHERE "userId"=$1 AND id=ANY($2::text[])', [
      owner,
      names.map((_, i) => campaign + "-c" + (i + 1)),
    ]);
    await db.query('DELETE FROM scalar_outreach_mailboxes WHERE "userId"=$1 AND id=$2', [owner, mailbox]);
    if (prior)
      await db.query(
        `UPDATE outreach_settings SET "postalAddress"=$1,"sendingPaused"=$2,"sendingPausedReason"=$3,"sendingPausedAt"=$4 WHERE "userId"=$5`,
        [prior.postalAddress, prior.sendingPaused, prior.sendingPausedReason, prior.sendingPausedAt, owner],
      );
    else await db.query('DELETE FROM outreach_settings WHERE id=$1 AND "userId"=$2', [campaign, owner]);
  } finally {
    await db.end();
  }
}
