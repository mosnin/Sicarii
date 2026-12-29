"""Run with the Admetos event schema path and Scalar contract export. Marketer must be on PYTHONPATH."""
from datetime import datetime, UTC, timedelta
import sys
from marketer.revenue.opportunities import parse_receipt
import itertools, json, dataclasses, jsonschema
from marketer.revenue import engine
from marketer.revenue.sources import ScalarSource
from marketer.admetos_bus import sign_webhook
from marketer.revenue.contracts import Outcome, Consent, Touch, Policy, campaign_channel
schema = json.load(open(sys.argv[1]))
bundle = json.load(open(sys.argv[2]))
events = bundle['deals']
jsonschema.Draft202012Validator(schema, format_checker=jsonschema.FormatChecker()).validate(bundle['graph'])
assert bundle['graph']['subject'] == events[0]['subject']
assert len(events) == 4 and len(bundle['receipts']) == 2
outcomes = []
for event in events:
    jsonschema.Draft202012Validator(schema, format_checker=jsonschema.FormatChecker()).validate(event)
    body = json.dumps(event).encode()
    e = ScalarSource().parse(body, sign_webhook('fixture', body), ['fixture'])
    outcomes.append(Outcome(id=e.event_id, **{f.name: getattr(e, f.name) for f in dataclasses.fields(Outcome) if f.name != 'id'}))
print('parsed', [(o.state, o.value_minor, o.observed_at, o.closed_at) for o in outcomes])
initial = outcomes[0]
person = initial.subject
campaign = 'urn:admetos:marketer:ad_campaign:11111111-1111-1111-1111-111111111111'
touch = Touch('touch', person, campaign, campaign_channel(campaign), initial.observed_at - timedelta(days=1))
grant = Consent('permission', person, 'attribution', 'granted', initial.observed_at - timedelta(days=2), 'v1')
revoke = Consent('withdrawal', person, 'attribution', 'revoked', initial.observed_at + timedelta(hours=2), 'v1')

def credit(events, as_of, permissions):
    return engine.attribute(outcomes=events, as_of=as_of, consents=permissions, policy=Policy(), touches=[touch]).revenue.get('USD', {}).get('attributed_minor', 0)
runs = 0
for order in itertools.permutations(outcomes):
    for extra in [None, *outcomes]:
        rows = list(order) + ([extra] if extra else [])
        c = [credit(rows, o.observed_at, [grant]) for o in outcomes]
        assert c == [1250000, 750000, 0, 0], c
        assert credit(rows, outcomes[1].observed_at, []) == 0
        assert credit(rows, outcomes[1].observed_at, [grant, revoke]) == 0
        runs += 1
print('orders including reruns with one duplicate', runs, 'current/history totals', c, 'without grant and withdrawal checks passed')
now = datetime(2026, 12, 18, 12, tzinfo=UTC)
for e in bundle['receipts']:
    jsonschema.Draft202012Validator(schema, format_checker=jsonschema.FormatChecker()).validate(e)
    b = json.dumps(e).encode()
    event, r = parse_receipt(b, sign_webhook('fixture', b, now=int(now.timestamp())), ['fixture'], now=now)
    assert r.contact == person and str(r.reference) == '11111111-1111-4111-8111-111111111111'
    print(event['type'], r.contact, r.reference, 'accepted')
