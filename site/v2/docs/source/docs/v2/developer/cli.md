# CLI reference

Run from the repository root using Node 22.22.0:

```sh
node off-chain/sdk/src/v2/cli.ts help
node off-chain/sdk/src/v2/cli.ts balance --network "$DOC_NETWORK" --org "$DOC_ORG" --account "$DOC_ACCOUNT"
```

There is no installed global `warppact-v2` bin in package.json. `WP_GATEWAY_URL` or `WP_GATEWAY_PORT` chooses one service origin. `WP_TOKEN_FILE` takes precedence over `WP_AGENT_TOKEN_FILE`; the existing token file must be private (0600 on POSIX). For human commands select the organization API origin and a human session file. Agent credentials never gain business administration through CLI flags.

Seven agent commands: select, balance, permissions, preview, pay, status, receipt. Select supports cursor/limit. Other commands require vault scope. Preview/pay take one of --intent or --intent-file; pay also requires --digest. Status takes --op and optional --wait-ms; receipt takes --receipt. Output defaults to JSON; --format human is available. No secret/token/signing-key flags are allowed.

`recovery-plan --input file` is local plan generation without gateway credentials, and `payroll-claimable --input lock.json --at-ms timestamp` calculates claimability. Neither submits transactions.

## Extended commands and dispatch

The source command enum and dispatcher below are generated verbatim so each accepted flag/input maps to the actual SDK method. Some convenience commands target unregistered extended page URLs; [SDK gaps](sdk.md) apply. Proposal-execute marks database state only.

```ts
export const EXTENDED_CLI_VERBS = [
  'org-enroll',
  'org-health',
  'member-list',
  'member-add',
  'member-status',
  'member-assign',
  'vault-list',
  'vault-register',
  'vault-rotate',
  'vault-projections',
  'agent-list',
  'agent-register',
  'agent-provision',
  'agent-rotate',
  'agent-status',
  'agent-authorize',
  'merchant-list',
  'merchant-register',
  'merchant-quote',
  'merchant-fetch',
  'policy-list',
  'policy-snapshot',
  'treasury-list',
  'expense-list',
  'expense-create',
  'journal-record',
  'payroll-list',
  'payroll-claimable',
  'campaign-list',
  'proposal-list',
  'proposal-create',
  'proposal-vote',
  'proposal-execute',
  'proposal-cancel',
  'analytics-overview',
  'analytics-summary',
  'report-journal',
] as const;


```

```ts
    case 'org-enroll': {
      if (!flags.name || !cmd.network) throw new WarpPactV2Error('INVALID');
      return client.orgs.enroll({ name: flags.name, network: hexHash(cmd.network) });
    }
    case 'org-health':
      return client.orgs.health(oBase());
    case 'member-list':
      return client.orgs.members.list(oBase(), selectOpts());
    case 'member-add':
      return client.orgs.members.add(oBase(), {
        userId: uuidV4(flags.user),
        role: flags.role as Parameters<typeof client.orgs.members.add>[1]['role'],
        ...(flags.status
          ? { status: flags.status as Parameters<typeof client.orgs.members.add>[1]['status'] }
          : {}),
      });
    case 'member-status':
      return client.orgs.members.updateStatus(
        oBase(),
        uuidV4(flags.user),
        flags.status as Parameters<typeof client.orgs.members.updateStatus>[2],
      );
    case 'member-assign':
      return client.orgs.members.assignVault(oBase(), uuidV4(flags.user), hexKey(cmd.account));
    case 'vault-list':
      return client.vaults.list(oBase(), selectOpts());
    case 'vault-register': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.vaults.register(
        oBase(),
        body as Parameters<typeof client.vaults.register>[1],
      );
    }
    case 'vault-rotate': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.vaults.rotateOwners(
        vBase(),
        body as Parameters<typeof client.vaults.rotateOwners>[1],
      );
    }
    case 'vault-projections':
      return client.vaults.projections(vBase(), selectOpts());
    case 'agent-list':
      return client.agents.list(vBase(), selectOpts());
    case 'agent-register': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.agents.register(
        vBase(),
        body as Parameters<typeof client.agents.register>[1],
      );
    }
    case 'agent-provision': {
      if (!flags.expiry) throw new WarpPactV2Error('INVALID');
      const res = await client.agents.provision(vBase(), uuidV4(flags.principal), {
        expiry: c.amount(flags.expiry),
      });
      if (flags['out-token-file']) {
        writeTokenSecurely(flags['out-token-file'], res.token, deps.writeTokenFile);
      }
      return res;
    }
    case 'agent-rotate': {
      if (!flags.expiry) throw new WarpPactV2Error('INVALID');
      const res = await client.agents.rotate(vBase(), uuidV4(flags.principal), {
        expiry: c.amount(flags.expiry),
        ...(flags['old-credential'] ? { oldCredentialId: uuidV4(flags['old-credential']) } : {}),
        ...(flags['new-key-hash'] ? { newKeyHash: hexHash(flags['new-key-hash']) } : {}),
      });
      if (flags['out-token-file']) {
        writeTokenSecurely(flags['out-token-file'], res.token, deps.writeTokenFile);
      }
      return res;
    }
    case 'agent-status':
      return client.agents.updateStatus(
        vBase(),
        uuidV4(flags.principal),
        flags.status as Parameters<typeof client.agents.updateStatus>[2],
      );
    case 'agent-authorize':
      if (!flags.verb) throw new WarpPactV2Error('INVALID');
      return client.agents.authorize(vBase(), flags.verb);
    case 'merchant-list':
      return client.merchants.list(oBase(), selectOpts());
    case 'merchant-register':
      if (!flags.label) throw new WarpPactV2Error('INVALID');
      return client.merchants.register(oBase(), {
        id: hexHash(flags.id),
        address: flags.address ?? '',
        label: flags.label,
      });
    case 'merchant-quote': {
      const b = vBase();
      if (!flags.resource) throw new WarpPactV2Error('INVALID');
      return client.merchants.commerce.probeChallenge(
        {
          network: b.network,
          org: b.org,
          account: b.account,
          principal: uuidV4(flags.principal),
        },
        flags.resource,
        uuidV4(flags['intent-key']),
      );
    }
    case 'merchant-fetch': {
      if (!flags.resource) throw new WarpPactV2Error('INVALID');
      return client.merchants.commerce.fetchPaidResource({
        resourceUrl: flags.resource,
        quoteId: uuidV4(flags.quote),
        paymentSignature: flags.signature,
        expectedResourceHash: flags['resource-hash'],
      });
    }
    case 'policy-list':
      return client.policies.list(oBase(), orgQueryOpts());
    case 'policy-snapshot': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.policies.recordSnapshot(
        vBase(),
        body as Parameters<typeof client.policies.recordSnapshot>[1],
      );
    }
    case 'treasury-list':
      return client.treasury.list(oBase(), orgQueryOpts());
    case 'expense-list':
      return client.treasury.listExpenses(vBase(), selectOpts());
    case 'expense-create':
      if (!flags.category) throw new WarpPactV2Error('INVALID');
      return client.treasury.createExpense(vBase(), {
        ...(flags.id ? { id: uuidV4(flags.id) } : {}),
        op: uuidV4(flags.op),
        category: flags.category,
        ...(flags.status
          ? { status: flags.status as Parameters<typeof client.treasury.createExpense>[1]['status'] }
          : {}),
      });
    case 'journal-record': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.treasury.recordJournalLegs(
        vBase(),
        body.legs as Parameters<typeof client.treasury.recordJournalLegs>[1],
      );
    }
    case 'payroll-list':
      return client.payroll.listLocks(oBase(), orgQueryOpts());
    case 'campaign-list':
      return client.rewards.listPools(oBase(), orgQueryOpts());
    case 'proposal-list':
      return client.governance.listProposals(vBase(), selectOpts());
    case 'proposal-create': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.governance.createProposal(
        vBase(),
        body as Parameters<typeof client.governance.createProposal>[1],
      );
    }
    case 'proposal-vote': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.governance.castVote(
        vBase(),
        hexHash(flags.digest),
        body as Parameters<typeof client.governance.castVote>[2],
      );
    }
    case 'proposal-execute':
      return client.governance.executeProposal(vBase(), hexHash(flags.digest));
    case 'proposal-cancel':
      return client.governance.cancelProposal(vBase(), hexHash(flags.digest));
    case 'analytics-overview':
      return client.analytics.overview(oBase(), orgQueryOpts());
    case 'analytics-summary':
      return client.analytics.summary(oBase(), orgQueryOpts());
    case 'report-journal': {
      const reportFmt = flags['report-format'] ?? 'json';
      if (reportFmt === 'csv') {
        return client.reports.journalCsv(oBase(), orgQueryOpts());
      }
      if (reportFmt !== 'json') throw new WarpPactV2Error('INVALID');
      return client.reports.journalJson(oBase(), orgQueryOpts());
    }
  }
}


```
