import { useState, type ReactNode } from 'react';
import { useRouter } from 'next/router';
import { ArrowLeft, Menu } from 'lucide-react';
import { AfuCloudLogo } from '@/components/afucloud-logo';
import { AppBackdrop } from '@/components/app-backdrop';
import { Sidebar } from '@/components/sidebar';
import { AiCopilot } from '@/components/ai-copilot';
import { DomainCartProvider } from '@/components/domain-cart-context';
import { ThemeToggle } from '@/components/theme-toggle';
import { appPageTitle, appParentPath, isTopLevelPath } from '@/lib/app-navigation';

export function AppLayout({ children }: { children: ReactNode }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const router = useRouter();
  const pathname = router.asPath.split(/[?#]/, 1)[0] || '/';
  const nested = !isTopLevelPath(pathname);

  const goBack = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back();
      return;
    }
    void router.push(appParentPath(pathname));
  };

  return (
    <DomainCartProvider>
    <div className="relative isolate flex min-h-[100dvh] bg-background">
      <AppBackdrop />
      <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <main className="relative z-10 min-w-0 flex-1 overflow-x-hidden lg:pl-60 min-h-[100dvh]">
        <header className="lg:hidden sticky top-0 z-30 flex h-14 items-center gap-1.5 border-b border-border/70 bg-background/70 backdrop-blur-xl px-3">
          {nested && (
            <button
              onClick={goBack}
              data-testid="button-mobile-back"
              className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              aria-label="Go back"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <AfuCloudLogo className="h-6 w-6 shrink-0" />
            <span className="truncate text-sm font-semibold tracking-tight">
              {appPageTitle(pathname)}
            </span>
          </div>
          <ThemeToggle className="text-muted-foreground hover:bg-muted hover:text-foreground" />
          <button
            onClick={() => setSidebarOpen(true)}
            data-testid="button-mobile-menu"
            className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </button>
        </header>
        <div className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {children}
        </div>
      </main>
      <AiCopilot />
    </div>
    </DomainCartProvider>
  );
}
