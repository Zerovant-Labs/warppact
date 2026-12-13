import { parseRouteV2, titleV2, type RouteV2Page } from './routes.ts';
import { renderShellHtml, type PageContext } from './pages.ts';
import { exportJournalCsv, exportJournalJson } from './reports.ts';

export type MountV2Deps = {
  readonly getContext: (route: RouteV2Page) => PageContext | Promise<PageContext>;
  readonly onRetryRead?: (route: RouteV2Page) => void;
  readonly onWriteAction?: (actionId: string, route: RouteV2Page) => void;
};

export function mountV2(root: HTMLElement, deps: MountV2Deps): { navigate(path: string): void } {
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

    root.querySelector('#wp-v2-retry-read')?.addEventListener('click', () => {
      deps.onRetryRead?.(route);
      void render(false);
    });

    root.querySelector('#wp-v2-export-csv')?.addEventListener('click', () => {
      triggerDownload('warppact-v2-journal.csv', 'text/csv;charset=utf-8', exportJournalCsv(ctx.journalRows));
      announce('CSV journal exported');
    });

    root.querySelector('#wp-v2-export-json')?.addEventListener('click', () => {
      triggerDownload('warppact-v2-journal.json', 'application/json', exportJournalJson(ctx.journalRows));
      announce('JSON journal exported');
    });

    root.querySelectorAll('button[data-write-action="true"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if ((btn as HTMLButtonElement).disabled) return;
        deps.onWriteAction?.(btn.id, route);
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
  return { navigate };
}
