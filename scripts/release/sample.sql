-- Synthetic data for the disposable upgrade exercise. Two organizations,
-- duplicate display names, quoted identifiers in values, JSON, NULLs,
-- signed balances, a vector, a pending event and a historical sale.
INSERT INTO users(id,"clerkId",email,"updatedAt")
  SELECT 'owner-'||n,'legacy-'||n,'owner-'||n||'@example.invalid',now() FROM generate_series(1,2) n;
INSERT INTO admetos_workspaces(id,issuer,"orgId","workspaceId")
  SELECT 'w-'||n,'https://accounts.example.invalid','org-'||n,'owner-'||n FROM generate_series(1,2) n;
INSERT INTO admetos_identities(id,issuer,subject,"userId",email,"lastSignInAt")
  SELECT 'subject-'||id, 'https://accounts.example.invalid','sub-'||id,id,email,now() FROM users;
INSERT INTO credit_ledger(id,"userId",delta,"balanceAfter",action) VALUES
  ('funded','owner-1',100,100,'grant'),('used','owner-1',-3,97,'research');
INSERT INTO conversations(id,"userId","updatedAt") VALUES ('convo','owner-1',now());
INSERT INTO messages(id,"conversationId",role,content)
  VALUES ('entry','convo','user',E'Line one\nLine two {"quoted",NULL}');
INSERT INTO memory_chunks(id,"userId",kind,content,embedding)
  VALUES ('context','owner-1','note','Example',array_fill(0.125::real,ARRAY[1536])::vector);
INSERT INTO entities(id,"userId",name,"updatedAt")
  SELECT 'entity-'||n,'owner-'||n,'Example organization',now() FROM generate_series(1,2) n;
INSERT INTO contacts(id,"userId","entityId",name,email,phone,"updatedAt")
  SELECT 'buyer-'||n,'owner-'||(n%2+1),'entity-'||(n%2+1),'Alex Example',
      'buyer-'||n||'@example.invalid',CASE n%3 WHEN 0 THEN NULL WHEN 1 THEN 'NULL' ELSE '' END,now()
  FROM generate_series(1,4097) n;
INSERT INTO contact_emails(id,"contactId",direction,subject,body,"sentAt","agentMailMessageId")
  VALUES ('history','buyer-2','INBOUND','Existing reply',E'One\nTwo','2026-02-23 09:13:11.321','provider-1');
INSERT INTO pipelines(id,"userId",name,"updatedAt") VALUES ('pipe','owner-1','Renewals',now());
INSERT INTO pipeline_entries(id,"userId","pipelineId","contactId",stage,amount,currency,"closedAt","updatedAt")
  VALUES ('sale','owner-1','pipe','buyer-2','WON',125099,'USD','2026-02-25 12:00:00.001',now());
INSERT INTO admetos_outbox(id,"orgId",envelope) VALUES
  ('event-1','org-1','{"version":1,"fields":["sent",null,""]}'), ('event-2','org-2','null');
