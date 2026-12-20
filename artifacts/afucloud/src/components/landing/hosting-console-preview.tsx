import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleX,
  Cloud,
  ExternalLink,
  GitBranch,
  Globe2,
  LayoutGrid,
  Minus,
  MoreVertical,
  Plus,
  RefreshCw,
  Rocket,
  ScrollText,
  Server,
  Settings,
  Share2,
  Shield,
  Square,
  Star,
  X,
} from 'lucide-react';
import { AfuCloudLogo } from '@/components/afucloud-logo';
import { cn } from '@/lib/utils';

const browserTabs = [
  'AfuCloud',
  'AfuMail',
  'AfuSearc',
  'AfuCloud',
  'AfuChat',
  'AfuCloud',
  'AfuMail',
  'AfuChat',
  'AfuCloud',
  'AfuMail',
  'AfuChat',
  'Google',
  'AfuCh…',
];

const consoleNav = [
  { label: 'Overview', icon: LayoutGrid },
  { label: 'Projects', icon: Cloud },
  { label: 'Domains', icon: Globe2 },
  { label: 'Hosting', icon: Server },
  { label: 'Settings', icon: Settings },
];

const consoleTabs = ['Overview', 'Deployments', 'Environment', 'Domains', 'Analytics'];

const consoleStats = [
  { label: 'Live deployments', value: '3' },
  { label: 'Requests today', value: '128.4k' },
  { label: 'Bandwidth', value: '8.7 GB' },
  { label: 'Build minutes', value: '42m' },
];

const consoleDeployments = [
  { project: 'AfuChat', branch: 'main', status: 'Success', time: '2m 34s' },
  { project: 'AfuMail', branch: 'main', status: 'Building', time: '1m 08s' },
  { project: 'AfuSearch', branch: 'release', status: 'Success', time: '3m 12s' },
];

const buildLogLines = [
  '[20:14:12] Installing dependencies...',
  '[20:14:18] Running build command: npm run build',
  '[20:14:45] Build completed with exit code 0',
  '[20:15:05] Uploading artifacts...',
  '[20:15:20] Build completed successfully!',
  '[20:15:25] Deploying to production...',
  '[20:15:28] Deployment finished!',
];

const deployLogLines = [
  '[20:15:25] Deploying to production...',
  '[20:15:26] Syncing 42 assets to the edge network',
  '[20:15:27] Issuing TLS certificate for your-app.afuchat.com',
  '[20:15:28] Deployment live in 6 regions',
];

function BrowserTabs() {
  return (
    <div className="flex items-end gap-[3px] bg-[#EDF0F1] px-2 pt-2">
      <div className="flex min-w-0 flex-1 items-end gap-[3px] overflow-hidden">
        {browserTabs.map((tab, index) => (
          <div
            key={`${tab}-${index}`}
            className={cn(
              'flex min-w-0 items-center gap-1 rounded-t-[4px] px-1.5 py-1 text-[7px] leading-none',
              index === 0 ? 'bg-white text-[#33403C]' : 'text-[#8B9794]',
              index > 3 && 'hidden sm:flex',
            )}
          >
            <span
              className={cn(
                'h-1.5 w-1.5 shrink-0 rounded-[1px]',
                index % 3 === 0 ? 'bg-[#07965B]' : index % 3 === 1 ? 'bg-[#3B82F6]' : 'bg-[#F59E0B]',
              )}
            />
            <span className="max-w-[52px] truncate">{tab}</span>
            <X className="h-1.5 w-1.5 shrink-0 opacity-50" aria-hidden="true" />
          </div>
        ))}
        <Plus className="mb-1 ml-1 h-2 w-2 shrink-0 text-[#8B9794]" aria-hidden="true" />
      </div>
      <div className="mb-1 flex shrink-0 items-center gap-2.5 pl-2 text-[#7C8A87]">
        <Minus className="h-2 w-2" aria-hidden="true" />
        <Square className="h-2 w-2" aria-hidden="true" />
        <X className="h-2 w-2" aria-hidden="true" />
      </div>
    </div>
  );
}

function BrowserToolbar() {
  return (
    <div className="flex items-center gap-2.5 border-b border-[#E1E7E5] bg-[#F4F7F7] px-3 py-1.5">
      <div className="flex items-center gap-2 text-[#6C7A77]">
        <ArrowLeft className="h-2.5 w-2.5" aria-hidden="true" />
        <ArrowRight className="h-2.5 w-2.5 opacity-40" aria-hidden="true" />
        <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-[9px] text-[#5A6A66] ring-1 ring-[#E3E8E6]">
        <Shield className="h-2.5 w-2.5 shrink-0 text-[#07965B]" aria-hidden="true" />
        <span className="truncate">cloud.afuchat.com/hosting</span>
      </div>
      <div className="flex items-center gap-2 text-[#7C8A87]">
        <Share2 className="h-2.5 w-2.5" aria-hidden="true" />
        <Star className="h-2.5 w-2.5" aria-hidden="true" />
        <span className="hidden h-3.5 w-3.5 rounded-full bg-[#0EA85F] text-[6px] font-bold leading-[14px] text-white sm:block text-center">
          A
        </span>
        <MoreVertical className="h-2.5 w-2.5" aria-hidden="true" />
      </div>
    </div>
  );
}

function ConsoleBehind({ dimmed, onOpenDetails }: { dimmed: boolean; onOpenDetails: () => void }) {
  return (
    <div
      aria-hidden={dimmed}
      className={cn(
        'absolute inset-0 flex overflow-hidden bg-[#333939]',
        dimmed && 'pointer-events-none opacity-45',
      )}
    >
      <aside className="hidden w-[112px] shrink-0 border-r border-white/5 bg-[#2E3434] px-2.5 py-3 md:block">
        <div className="flex items-center gap-1.5">
          <AfuCloudLogo className="h-3.5 w-3.5" />
          <span className="text-[9px] font-semibold text-white/85">AfuCloud</span>
        </div>
        <ul className="mt-4 space-y-1">
          {consoleNav.map((item) => (
            <li key={item.label}>
              <span
                className={cn(
                  'flex items-center gap-1.5 rounded-[3px] px-1.5 py-1 text-[9px]',
                  item.label === 'Hosting'
                    ? 'bg-white/10 text-white'
                    : 'text-white/45',
                )}
              >
                <item.icon className="h-2.5 w-2.5" aria-hidden="true" />
                {item.label}
              </span>
            </li>
          ))}
        </ul>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-1.5 border-b border-white/5 px-3 py-1.5 text-[9px] text-white/35">
          <span>All Projects</span>
          <span aria-hidden="true">/</span>
          <span>Projects</span>
          <span aria-hidden="true">/</span>
          <span>all-projects</span>
          <span aria-hidden="true">/</span>
          <span className="text-white/70">Hosting</span>
        </div>

        <div className="flex items-center gap-3 border-b border-white/5 px-3 py-1.5">
          {consoleTabs.map((tab) => (
            <span
              key={tab}
              className={cn(
                'text-[10px]',
                tab === 'Deployments'
                  ? 'border-b border-[#0EA85F] pb-1 font-medium text-white'
                  : 'text-white/45',
              )}
            >
              {tab}
            </span>
          ))}
          <span className="ml-auto inline-flex items-center gap-1 rounded-[3px] bg-[#0B4A36] px-2 py-1 text-[9px] font-semibold text-white ring-1 ring-white/10">
            <Rocket className="h-2.5 w-2.5" aria-hidden="true" />
            Deploy
          </span>
        </div>

        <div className="flex-1 overflow-hidden px-3 py-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {consoleStats.map((stat) => (
              <div key={stat.label} className="rounded-[4px] bg-white/[0.04] px-2 py-1.5 ring-1 ring-white/5">
                <p className="text-[8px] text-white/40">{stat.label}</p>
                <p className="mt-0.5 font-mono text-[11px] font-medium text-white/85">{stat.value}</p>
              </div>
            ))}
          </div>

          <div className="mt-3 rounded-[4px] bg-white/[0.03] ring-1 ring-white/5">
            <div className="flex items-center gap-2 border-b border-white/5 px-2 py-1.5 text-[8px] uppercase tracking-wide text-white/35">
              <span>Recent deployments</span>
              <span className="ml-auto inline-flex items-center gap-1 text-[#0EA85F]">
                <span className="h-1 w-1 rounded-full bg-[#0EA85F]" aria-hidden="true" />
                Live
              </span>
            </div>
            {consoleDeployments.map((deployment, index) => (
              <div
                key={deployment.project}
                className="flex items-center gap-2 border-b border-white/5 px-2 py-1.5 text-[9px] text-white/60 last:border-b-0"
              >
                <Cloud className="h-2.5 w-2.5 text-white/35" aria-hidden="true" />
                <span className="text-white/85">{deployment.project}</span>
                <span className="inline-flex items-center gap-1 text-white/35">
                  <GitBranch className="h-2 w-2" aria-hidden="true" />
                  {deployment.branch}
                </span>
                <span
                  className={cn(
                    'ml-auto rounded-full px-1.5 py-[1px] text-[8px] font-medium',
                    deployment.status === 'Success'
                      ? 'bg-[#0EA85F]/15 text-[#3FDB9C]'
                      : 'bg-[#F59E0B]/15 text-[#F0B34B]',
                  )}
                >
                  {deployment.status}
                </span>
                <span className="font-mono text-white/40">{deployment.time}</span>
                {index === 0 ? (
                  <button
                    type="button"
                    onClick={onOpenDetails}
                    className="rounded-[3px] px-1.5 py-[1px] text-[8px] font-medium text-white ring-1 ring-white/20 hover:bg-white/10"
                  >
                    View
                  </button>
                ) : (
                  <span className="rounded-[3px] px-1.5 py-[1px] text-[8px] text-white/25 ring-1 ring-white/10">
                    View
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function MetaRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="w-[98px] shrink-0 text-[10.5px] text-[#7A8A86]">{label}</span>
      <span className="min-w-0 text-[10.5px] font-medium text-[#0A1017]">{children}</span>
    </div>
  );
}

function DeploymentDetails({ onClose }: { onClose: () => void }) {
  const [logTab, setLogTab] = useState<'build' | 'deploy'>('build');
  const logLines = logTab === 'build' ? buildLogLines : deployLogLines;

  return (
    <div className="relative z-10 w-full max-w-[520px] rounded-xl bg-white p-3 text-left shadow-[0_24px_60px_-20px_rgba(4,40,26,0.55)] ring-1 ring-black/5 sm:p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md bg-[#07965B]">
            <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} aria-hidden="true" />
          </span>
          <h3 className="text-[14px] font-semibold tracking-tight text-[#0A1017]">Deployment Details</h3>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-md border border-[#E3E8E6] px-2 py-1 text-[11px] font-medium text-[#3B4A46]">
            <ScrollText className="h-3 w-3" aria-hidden="true" />
            Logs
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close deployment details"
            className="rounded-md p-1 text-[#8A9995] transition-colors hover:bg-[#F3F7F5] hover:text-[#3B4A46]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-x-5 gap-y-1.5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <MetaRow label="Project">
            AfuChat{' '}
            <span className="cursor-pointer text-[#07965B] underline underline-offset-2">Edit</span>
          </MetaRow>
          <MetaRow label="Branch">
            <span className="inline-flex items-center gap-1">
              main <ChevronDown className="h-2.5 w-2.5 text-[#8A9995]" aria-hidden="true" />
            </span>
          </MetaRow>
          <MetaRow label="Build Command">npm run build</MetaRow>
          <MetaRow label="Output Directory">dist</MetaRow>
          <MetaRow label="Environment Variables">None</MetaRow>
        </div>
        <div className="space-y-1.5">
          <MetaRow label="Status">
            <span className="inline-flex items-center gap-1 font-semibold text-[#07965B]">
              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              Success
            </span>
          </MetaRow>
          <MetaRow label="Deployed At">Dec 19, 2026, 8:15 PM</MetaRow>
          <MetaRow label="Build Time">2m 34s</MetaRow>
          <MetaRow label="Build Size">8.7 MB</MetaRow>
          <MetaRow label="Region">Global</MetaRow>
          <MetaRow label="URL">
            <span className="inline-flex items-center gap-1 text-[#2563EB]">
              https://your-app.afuchat.com
              <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
            </span>
          </MetaRow>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-4 border-b border-[#EEF2F0]">
        {(
          [
            { key: 'build', label: 'Build Logs' },
            { key: 'deploy', label: 'Deploy Logs' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setLogTab(tab.key)}
            className={cn(
              '-mb-px border-b-2 pb-1.5 text-[11px] font-medium transition-colors',
              logTab === tab.key
                ? 'border-[#07965B] text-[#0A1017]'
                : 'border-transparent text-[#8A9995] hover:text-[#3B4A46]',
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="mt-2 max-h-[124px] overflow-y-auto rounded-md bg-[#F3F5F6] p-2 font-mono text-[9.5px] leading-[1.55] text-[#4A5A56]">
        {logLines.map((line) => (
          <div key={line} className="flex items-start gap-1.5">
            <CheckCircle2 className="mt-[3px] h-2.5 w-2.5 shrink-0 text-[#07965B]" aria-hidden="true" />
            <span className="text-[#8A9995]">{line.slice(0, 10)}</span>
            <span className="min-w-0 break-words">{line.slice(11)}</span>
          </div>
        ))}
      </div>

      <div className="mt-2.5 flex items-center justify-between">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#E3E8E6] px-2.5 py-1.5 text-[11px] font-medium text-[#3B4A46] transition-colors hover:bg-[#F3F7F5]"
        >
          <CircleX className="h-3 w-3 text-[#E5484D]" aria-hidden="true" />
          Cancel
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md bg-[#07965B] px-3 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#067F4D]"
        >
          Close
        </button>
      </div>
    </div>
  );
}

/**
 * The hero browser mockup: the AfuCloud hosting console with a deployment
 * details panel open on top, exactly as it appears in the product.
 */
export function HostingConsolePreview() {
  const [detailsOpen, setDetailsOpen] = useState(true);

  return (
    <div className="overflow-hidden rounded-[10px] bg-white shadow-[0_28px_70px_-30px_rgba(6,58,38,0.45)] ring-1 ring-black/10">
      <BrowserTabs />
      <BrowserToolbar />
      <div className="relative flex min-h-[392px] items-center justify-center overflow-hidden bg-[#333939] px-3 py-5 sm:px-6">
        <ConsoleBehind dimmed={detailsOpen} onOpenDetails={() => setDetailsOpen(true)} />
        {detailsOpen && <DeploymentDetails onClose={() => setDetailsOpen(false)} />}
      </div>
    </div>
  );
}
