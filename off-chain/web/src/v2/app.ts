import { renderShellHtml, type PageContext } from './pages.ts';
import { exportJournalCsv, exportJournalJson } from './reports.ts';
import { parseRouteV2, titleV2, type RouteV2Page } from './routes.ts';

export type WriteFormSnapshot = Readonly<Record<string, string>>;

export type MountV2Deps = {
  readonly getContext: (route: RouteV2Page) => PageContext | Promise<PageContext>;
  readonly onRetryRead?: (route: RouteV2Page) => void | Promise<void>;
  readonly onWriteAction?: (
    actionId: string,
    route: RouteV2Page,
    formValues?: WriteFormSnapshot,
  ) => void | Promise<void>;
  readonly onConnectWallet?: (walletKey: string, route: RouteV2Page) => void | Promise<void>;
  readonly onSwitchWallet?: (walletKey: string, route: RouteV2Page) => void | Promise<void>;
  readonly onDisconnectWallet?: (walletKey: string, route: RouteV2Page) => void | Promise<void>;
  readonly onSelectVault?: (account: string, route: RouteV2Page) => void | Promise<void>;
  readonly onWizardStep?: (
    direction: 'next' | 'prev',
    values: WriteFormSnapshot,
    route: RouteV2Page,
  ) => void | Promise<void>;
  readonly onBrowserPreview?: (values: WriteFormSnapshot, route: RouteV2Page) => void | Promise<void>;
  readonly onFetchOwnerReceipts?: (route: RouteV2Page) => void | Promise<void>;
  readonly onDownloadOwnerReceipt?: (quoteId: string, route: RouteV2Page) => void | Promise<void>;
  readonly onBuildRecoveryPlan?: (values: WriteFormSnapshot, route: RouteV2Page) => void | Promise<void>;
};

function collectFormSnapshot(root: HTMLElement): WriteFormSnapshot {
  const out: Record<string, string> = {};
  root.querySelectorAll('input, select').forEach((el) => {
    const id = el.id;
    if (!id) return;
    if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) {
      out[id] = el.value;
    }
  });
  return out;
}

export function mountV2(root: HTMLElement, deps: MountV2Deps): { navigate(path: string): void; refresh(): Promise<void> } {
  let renderToken = 0;

  function announce(msg: string): void {
    const region = root.querySelector('#wp-v2-status');
    if (!region) return;
    region.textContent = '';
    setTimeout(() => {
      region.textContent = msg;
    }, 20);
  }

  function triggerDownload(filename: string, mime: string, text: string): void {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function render(moveFocus: boolean): Promise<void> {
    const current = ++renderToken;
    const parsed = parseRouteV2(location.pathname, location.search);
    const route: RouteV2Page =
      parsed.version === 'v2' ? parsed : { version: 'v2', page: 'overview', target: null };
    document.title = titleV2(route);
    const ctx = await deps.getContext(route);
    if (current !== renderToken) return;

    root.innerHTML = renderShellHtml(route, ctx);

    const sidebar = root.querySelector('#wp-v2-sidebar');
    const menuBtn = root.querySelector('#wp-v2-menu') as HTMLButtonElement | null;
    if (sidebar && menuBtn) {
      menuBtn.addEventListener('click', () => {
        const open = !sidebar.classList.contains('open');
        sidebar.classList.toggle('open', open);
        menuBtn.setAttribute('aria-expanded', String(open));
      });
      sidebar.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Escape' && sidebar.classList.contains('open')) {
          sidebar.classList.remove('open');
          menuBtn.setAttribute('aria-expanded', 'false');
          menuBtn.focus();
        }
      });
    }

    root.querySelector('.skip-link')?.addEventListener('click', (e) => {
      e.preventDefault();
      const main = root.querySelector('#main') as HTMLElement | null;
      main?.focus();
    });

    root.querySelector('#wp-v2-retry-read')?.addEventListener('click', async () => {
      await deps.onRetryRead?.(route);
      await render(false);
    });

    root.querySelector('#wp-v2-export-csv')?.addEventListener('click', () => {
      triggerDownload('warppact-v2-journal.csv', 'text/csv;charset=utf-8', exportJournalCsv(ctx.journalRows));
      announce('CSV journal exported');
    });

    root.querySelector('#wp-v2-export-json')?.addEventListener('click', () => {
      triggerDownload('warppact-v2-journal.json', 'application/json', exportJournalJson(ctx.journalRows));
      announce('JSON journal exported');
    });

    root.querySelector('#wp-v2-download-recovery-json')?.addEventListener('click', () => {
      if (!ctx.recoveryPlan) return;
      triggerDownload('recovery-input.json', 'application/json', ctx.recoveryPlan.recoveryCliInputJson);
      announce('Recovery input JSON exported');
    });

    root.querySelectorAll('[data-connect-wallet]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.getAttribute('data-connect-wallet');
        if (!key) return;
        await deps.onConnectWallet?.(key, route);
        await render(false);
        announce('Wallet connection updated');
      });
    });

    root.querySelectorAll('[data-switch-wallet]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.getAttribute('data-switch-wallet');
        if (!key) return;
        await deps.onSwitchWallet?.(key, route);
        await render(false);
        announce('Active owner wallet switched');
      });
    });

    root.querySelectorAll('[data-disconnect-wallet]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.getAttribute('data-disconnect-wallet');
        if (!key) return;
        await deps.onDisconnectWallet?.(key, route);
        await render(false);
        announce('Wallet disconnected');
      });
    });

    root.querySelectorAll('[data-select-vault]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const account = btn.getAttribute('data-select-vault');
        if (!account) return;
        await deps.onSelectVault?.(account, route);
        await render(false);
        announce(`Selected vault ${account.slice(0, 8)}`);
      });
    });

    root.querySelector('#wp-v2-wiz-prev')?.addEventListener('click', async () => {
      await deps.onWizardStep?.('prev', collectFormSnapshot(root), route);
      await render(false);
    });

    root.querySelector('#wp-v2-wiz-next')?.addEventListener('click', async () => {
      await deps.onWizardStep?.('next', collectFormSnapshot(root), route);
      await render(false);
    });

    root.querySelector('#wp-v2-preview-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await deps.onBrowserPreview?.(collectFormSnapshot(root), route);
      await render(false);
      announce('Browser policy preview updated');
    });

    root.querySelector('#wp-v2-owner-receipts-fetch')?.addEventListener('click', async () => {
      await deps.onFetchOwnerReceipts?.(route);
      await render(false);
      announce('Owner receipts check finished');
    });

    root.querySelectorAll('[data-download-owner-receipt]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const quoteId = btn.getAttribute('data-download-owner-receipt');
        if (!quoteId) return;
        await deps.onDownloadOwnerReceipt?.(quoteId, route);
      });
    });

    root.querySelector('#wp-v2-recovery-build')?.addEventListener('click', async () => {
      await deps.onBuildRecoveryPlan?.(collectFormSnapshot(root), route);
      await render(false);
      announce('Recovery plan updated');
    });

    root.querySelectorAll('button[data-write-action="true"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if ((btn as HTMLButtonElement).disabled) return;
        await deps.onWriteAction?.(btn.id, route, collectFormSnapshot(root));
        await render(false);
      });
    });

    if (moveFocus) {
      const h1 = root.querySelector('h1') as HTMLElement | null;
      h1?.focus();
      announce(`${route.page} view ready`);
    }
  }

  function navigate(path: string): void {
    history.pushState(null, '', path);
    void render(true);
  }

  root.addEventListener('click', (event) => {
    const link = (event.target as Element | null)?.closest?.('a[data-link="true"]') as
      | HTMLAnchorElement
      | null;
    if (!link || event.defaultPrevented) return;
    const url = new URL(link.href, location.origin);
    if (url.origin !== location.origin) return;
    event.preventDefault();
    navigate(url.pathname + url.search);
  });

  addEventListener('popstate', () => void render(true));
  void render(false);
  return {
    navigate,
    refresh: () => render(false),
  };
}
