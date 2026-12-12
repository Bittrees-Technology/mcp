import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createMcpHandler} from '../src/service/http.mjs';
import {RolesConsumer} from '../src/service/roles-consumer.mjs';
import {emptyState} from '../src/service/store.mjs';
import {rolesObserver, rolesExecutionStatus, statusPage} from '../src/service/status.mjs';
import {executionVerification} from '../src/service/capabilities.mjs';

const active = {state:'observed', mcpPolicyActivated:true, policyRevision:'p1'};
const unverified = {consumerEnforcement:'not-integrated', liveExecution:'not-verified'};

function assertUnverified(roles) {
  assert.equal(roles.consumerEnforcement, unverified.consumerEnforcement);
  assert.equal(roles.liveExecution, unverified.liveExecution);
}

function checkPage(html) {
  const section = html.match(/<dt>Roles execution integration<\/dt><dd>(.*?)<\/dd>/s)?.[1];
  assert.ok(section);
  assert.match(section, /^not-integrated\./);
  assert.match(section, /Execution evidence: not-verified\./);
  assert.doesNotMatch(section, /\blive\b|verified-for-recorded-scope|required-source-and-ai/i);
}

for (const available of [false, true]) {
  test(`Roles status stays unverified with ${available ? 'active policy' : 'unavailable health'}`, async t => {
    const readiness = new RolesConsumer({bindings:[{}]}).readiness();
    assertUnverified(readiness);
    const observeRoles = rolesObserver(async () => ({
      ok:available,
      json:async () => ({mcpAuthority:{activated:true, policyRevision:'p1', signedRolesExecutionVerified:true}})
    }));
    const state = emptyState();
    const server = createServer(createMcpHandler({
      engine:{store:{transaction:async fn => fn(state)}}, observeRoles,
      // Stale or optimistic configuration must never override the observation or receipt.
      rolesReadiness:{...readiness, keysConfigured:true, consumerEnforcement:'integrated',
        liveExecution:'live', signedRolesExecutionVerified:true, state:'live'}
    }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const health = await (await fetch(base+'/health')).json();
    assertUnverified(health.rolesExecution);
    assert.equal(health.rolesExecution.signedRolesExecutionVerified, undefined);
    const report = await (await fetch(base+'/status.json')).json();
    const roles = report.capabilities.roles;
    assertUnverified(roles);
    assert.equal(roles.state, available ? 'observed' : 'unavailable');
    assert.equal(roles.mcpPolicyActivated, available ? true : undefined);
    assert.equal(roles.configuredBindings, 1);
    assert.equal(roles.keysConfigured, true);
    assert.equal(report.verification.state, 'not-verified');
    const html = await (await fetch(base+'/status')).text();
    checkPage(html);
    assert.ok(html.includes('MCP policy: '+(available ? 'active' : 'unknown')));
    roles.liveExecution = 'live';
    roles.consumerEnforcement = 'integrated';
    checkPage(statusPage(report));

    report.verification = {state:'verified-for-recorded-scope', signedRolesExecutionVerified:true};
    roles.consumerEnforcement = 'not-integrated';
    checkPage(statusPage(report));
    Object.assign(roles, rolesExecutionStatus(readiness, report.verification));
    if (available) {
      assert.match(statusPage(report), /<dd>integrated\. Roles health: observed.*Execution evidence: verified-for-recorded-scope\./);
    } else {
      checkPage(statusPage(report));
    }
  });
}

test('only current scoped evidence of signed Roles execution can report integration', () => {
  const context = {release:'r1', roles:active, now:Date.parse('2026-12-12T12:00:00Z')};
  const receipt = {
    passed:true, signedRolesExecutionVerified:true, release:'r1', policyRevision:'p1',
    scope:'synthetic test scope', checkedAt:'2026-12-12T11:00:00Z', expiresAt:'2026-12-12T13:00:00Z'
  };
  for (const change of [
    {signedRolesExecutionVerified:undefined}, {signedRolesExecutionVerified:'true'},
    {passed:false}, {scope:''}, {release:'old'}, {policyRevision:'old'},
    {expiresAt:'2026-12-12T12:00:00Z'}, {checkedAt:'2026-12-13T00:00:00Z'}
  ]) {
    const evidence = executionVerification({...receipt, ...change}, context);
    assert.equal(evidence.state, 'not-verified');
    assertUnverified(rolesExecutionStatus({}, evidence));
  }
  for (const roles of [{...active, state:'unavailable'}, {...active, mcpPolicyActivated:false}]) {
    assert.equal(executionVerification(receipt, {...context, roles}).state, 'not-verified');
  }
  assertUnverified(rolesExecutionStatus({}, {state:'verified-for-recorded-scope'}));
  const evidence = executionVerification(receipt, context);
  assert.equal(evidence.scope, receipt.scope);
  const projected = rolesExecutionStatus({}, evidence);
  assert.equal(projected.consumerEnforcement, 'integrated');
  assert.equal(projected.liveExecution, 'verified-for-recorded-scope');
});
