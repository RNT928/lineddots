// Lined Ops — the admin console (/admin). Sidebar shell with grouped sections,
// a collapsible rail and a section search. Staff gate: isAdmin here (UX) and
// server-side (every /api/admin/* route runs requireAdmin). Tabs live in
// src/admin/*; styles in src/admin/admin.css.
import './admin/admin.css';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
} from 'react';
import { useAuth } from './auth';
import { AdminItemsTab } from './economy/AdminItems';
import { AdminGrantTab } from './economy/AdminGrant';
import { AdminStaffTab } from './admin/AdminStaff';
import { EdgeTab } from './admin/AdminEdge';
import { AnticheatTab } from './admin/AdminAnticheat';
import { AnalysisTab } from './admin/AdminAnalysis';
import { AdminBansTab } from './admin/AdminBans';
import { AdminUpdateTab } from './admin/AdminUpdate';
import { LiveMatchesTab } from './admin/AdminLive';
import { ServersTab } from './admin/AdminServers';
import { AdminCodesTab } from './admin/AdminCodes';
import { AdminGiftsTab } from './admin/AdminGifts';
import { getJSON, type LiveCounts } from './admin/api';
import { EconomyTab, EngagementTab, OverviewTab, RetentionTab } from './admin/tabs-metrics';
import { FeedbackTab, MatchesTab, PlayersTab, TicketsTab } from './admin/tabs-tables';
import { fmt } from './admin/format';
import { Seg } from './admin/ui';
import {
  Activity,
  Ban,
  BarChart3,
  Blocks,
  ChevronDown,
  ChevronRight,
  Command,
  CreditCard,
  Gift,
  Globe,
  Hash,
  Inbox,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RefreshCw,
  Search,
  Server,
  Settings,
  Shield,
  Ticket,
  UserPlus,
  Users,
  X,
  type IconProps,
} from './admin/icons';

type Icon = ComponentType<IconProps>;

type Tab =
  | 'overview'
  | 'engagement'
  | 'economy'
  | 'retention'
  | 'matches'
  | 'players'
  | 'anticheat'
  | 'live'
  | 'servers'
  | 'analysis'
  | 'items'
  | 'grant'
  | 'staff'
  | 'edge'
  | 'bans'
  | 'codes'
  | 'gifts'
  | 'tickets'
  | 'feedback'
  | 'update';

type NavAction = 'search' | 'logout';

type NavItemData = {
  id: string;
  title: string;
  icon: Icon;
  badge?: number | string;
  shortcut?: string;
  children?: NavItemData[];
  tab?: Tab;
  href?: string;
  action?: NavAction;
};

type NavGroupData = {
  heading?: string;
  items: NavItemData[];
};

const NAV_GROUPS: NavGroupData[] = [
  {
    items: [
      { id: 'search', title: 'Search', icon: Search, shortcut: '⌘K', action: 'search' },
      { id: 'overview', title: 'Overview', icon: LayoutDashboard, tab: 'overview' },
      {
        id: 'group:analytics',
        title: 'Analytics',
        icon: Activity,
        children: [
          { id: 'engagement', title: 'Engagement', icon: Activity, tab: 'engagement' },
          { id: 'economy', title: 'Economy', icon: CreditCard, tab: 'economy' },
          { id: 'retention', title: 'Retention', icon: Users, tab: 'retention' },
        ],
      },
      {
        id: 'group:matches',
        title: 'Matches',
        icon: Hash,
        children: [
          { id: 'matches', title: 'Matches', icon: Hash, tab: 'matches' },
          { id: 'live', title: 'Live', icon: Play, tab: 'live' },
          { id: 'servers', title: 'Servers', icon: Server, tab: 'servers' },
          { id: 'analysis', title: 'Analysis', icon: BarChart3, tab: 'analysis' },
        ],
      },
      {
        id: 'group:players',
        title: 'Players',
        icon: Users,
        children: [
          { id: 'players', title: 'Players', icon: Users, tab: 'players' },
          { id: 'staff', title: 'Staff', icon: UserPlus, tab: 'staff' },
          { id: 'anticheat', title: 'Anti-cheat', icon: Shield, tab: 'anticheat' },
          { id: 'bans', title: 'Bans', icon: Ban, tab: 'bans' },
        ],
      },
    ],
  },
  {
    heading: 'Operate',
    items: [
      {
        id: 'group:items',
        title: 'Item economy',
        icon: Blocks,
        children: [
          { id: 'items', title: 'Items', icon: Package, tab: 'items' },
          { id: 'grant', title: 'Grant', icon: CreditCard, tab: 'grant' },
          { id: 'codes', title: 'Codes', icon: Hash, tab: 'codes' },
          { id: 'gifts', title: 'Gifts', icon: Gift, tab: 'gifts' },
        ],
      },
      {
        id: 'group:support',
        title: 'Support',
        icon: MessageSquare,
        children: [
          { id: 'tickets', title: 'Tickets', icon: Ticket, tab: 'tickets' },
          { id: 'feedback', title: 'Feedback', icon: MessageSquare, tab: 'feedback' },
        ],
      },
      {
        id: 'group:system',
        title: 'System',
        icon: Settings,
        children: [
          { id: 'edge', title: 'Edge', icon: Globe, tab: 'edge' },
          { id: 'update', title: 'Update', icon: RefreshCw, tab: 'update' },
        ],
      },
    ],
  },
];

const BOTTOM_ITEMS: NavItemData[] = [
  { id: 'mail', title: 'Mail', icon: Inbox, href: '/mail' },
  { id: 'arena', title: 'Arena', icon: Play, href: '/play' },
  { id: 'logout', title: 'Log out', icon: LogOut, action: 'logout' },
];

function flattenItems(items: NavItemData[]): NavItemData[] {
  return items.reduce<NavItemData[]>((acc, item) => {
    acc.push(item);
    if (item.children) acc.push(...flattenItems(item.children));
    return acc;
  }, []);
}

const FLAT_ITEMS = flattenItems([
  ...NAV_GROUPS.flatMap((g) => g.items),
  ...BOTTOM_ITEMS,
]);

const TAB_TITLE = Object.fromEntries(
  FLAT_ITEMS.filter((i) => i.tab).map((i) => [i.tab, i.title]),
) as Record<Tab, string>;

const SEARCH_ITEMS = FLAT_ITEMS.filter((i) => i.tab || i.href);
const ALL_TABS = FLAT_ITEMS.filter((i) => i.tab).map((i) => i.tab as Tab);
const RANGED: ReadonlySet<Tab> = new Set(['overview', 'engagement', 'economy']);

function containsActive(item: NavItemData, activeId: string): boolean {
  if (item.id === activeId) return true;
  return !!item.children?.some((c) => containsActive(c, activeId));
}

// #tab or #tab/player — survives reloads and lets Players deep-link.
function readHash(): { tab: Tab; player?: string } {
  const [t, p] = window.location.hash.replace(/^#/, '').split('/');
  const tab = (ALL_TABS as string[]).includes(t) ? (t as Tab) : 'overview';
  return { tab, player: p ? decodeURIComponent(p) : undefined };
}

function WorkspaceSwitcher() {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className='relative'>
      <button
        type='button'
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        className='flex w-full items-center justify-between rounded-lg px-2 py-2 mb-4 cursor-pointer transition-colors select-none group hover:bg-white/5'
      >
        <span className='flex items-center gap-3'>
          <span className='flex h-8 w-8 items-center justify-center rounded-[6px] bg-primary text-[13px] font-semibold text-primary-foreground shadow-sm'>
            L
          </span>
          <span className='flex flex-col overflow-hidden text-left'>
            <span className='mb-1 truncate max-w-[120px] text-[13px] font-medium leading-none text-foreground'>
              Lined Ops
            </span>
            <span className='text-[11px] leading-none text-muted-foreground'>Staff console</span>
          </span>
        </span>
        <ChevronDown
          className='h-4 w-4 shrink-0 text-muted-foreground/50 transition-colors group-hover:text-foreground/70'
          strokeWidth={1.5}
        />
      </button>

      {isOpen && (
        <>
          <div className='fixed inset-0 z-40' onClick={() => setIsOpen(false)} />
          <div className='absolute left-0 top-[52px] z-50 flex w-full flex-col gap-0.5 rounded-lg border border-border/50 bg-card py-1 shadow-xl'>
            <a
              href='/play'
              className='mx-1 rounded-md px-3 py-2 text-[13px] text-foreground/80 transition-colors hover:bg-white/5'
            >
              Arena
            </a>
            <a
              href='/mail'
              className='mx-1 rounded-md px-3 py-2 text-[13px] text-foreground/80 transition-colors hover:bg-white/5'
            >
              Mail
            </a>
          </div>
        </>
      )}
    </div>
  );
}

function NavItem({
  item,
  activeId,
  onSelect,
  level = 0,
  badge,
}: {
  item: NavItemData;
  activeId: string;
  onSelect: (item: NavItemData) => void;
  level?: number;
  badge?: Partial<Record<string, number>>;
}) {
  const isActive = activeId === item.id;
  const hasChildren = !!item.children;
  const childActive = hasChildren && containsActive(item, activeId);
  const [isOpen, setIsOpen] = useState(childActive);
  const count = badge?.[item.id] ?? item.badge;

  useEffect(() => {
    if (childActive) setIsOpen(true);
  }, [childActive]);

  const handleClick = () => {
    if (hasChildren) {
      setIsOpen(!isOpen);
    } else {
      onSelect(item);
    }
  };

  return (
    <div className='flex w-full flex-col'>
      <button
        type='button'
        aria-current={isActive ? 'page' : undefined}
        aria-expanded={hasChildren ? isOpen : undefined}
        className={`group flex w-full items-center justify-between rounded-[6px] px-2.5 py-[7px] text-left transition-all duration-200 select-none ${
          isActive
            ? 'bg-white/10 font-medium text-foreground'
            : childActive
              ? 'text-foreground/90 hover:bg-white/5'
              : 'text-muted-foreground hover:bg-white/5 hover:text-foreground/90'
        }`}
        style={{ paddingLeft: `${level * 12 + 10}px` }}
        onClick={handleClick}
      >
        <span className='flex items-center gap-2.5'>
          <item.icon
            className={`h-[16px] w-[16px] shrink-0 transition-colors ${
              isActive || childActive
                ? 'text-foreground'
                : 'text-muted-foreground/70 group-hover:text-foreground/70'
            }`}
            strokeWidth={1.5}
          />
          <span className='truncate text-[13px] tracking-wide'>{item.title}</span>
        </span>

        <span className='flex items-center gap-2'>
          {item.shortcut && (
            <kbd className='hidden h-5 items-center justify-center rounded-[4px] border border-border/50 bg-background/50 px-1.5 font-mono text-[10px] font-medium text-muted-foreground/60 shadow-xs group-hover:inline-flex'>
              {item.shortcut}
            </kbd>
          )}
          {!!count && (
            <span className='flex h-5 min-w-[20px] items-center justify-center rounded-full bg-primary/10 px-1.5 text-[10px] font-medium text-primary'>
              {count}
            </span>
          )}
          {hasChildren && (
            <ChevronRight
              className={`h-3.5 w-3.5 text-muted-foreground/50 transition-transform duration-200 ${
                isOpen ? 'rotate-90' : ''
              }`}
              strokeWidth={2}
            />
          )}
        </span>
      </button>

      {hasChildren && (
        <div
          className={`grid transition-[grid-template-rows,opacity] duration-300 ease-in-out ${
            isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
          }`}
        >
          <div className='relative mt-0.5 flex min-h-0 flex-col gap-0.5 overflow-hidden'>
            <div
              className='absolute bottom-0 top-0 border-l border-white/5'
              style={{ left: `${level * 12 + 17.5}px` }}
            />
            {item.children!.map((child) => (
              <NavItem
                key={child.id}
                item={child}
                activeId={activeId}
                onSelect={onSelect}
                level={level + 1}
                badge={badge}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function SidebarNav({
  className = '',
  activeId,
  onSelect,
  badge,
}: {
  className?: string;
  activeId: string;
  onSelect: (item: NavItemData) => void;
  badge?: Partial<Record<string, number>>;
}) {
  return (
    <div className={`flex h-full w-[260px] flex-col p-3 font-sans ${className}`}>
      <WorkspaceSwitcher />

      <div className='mt-2 flex flex-1 flex-col gap-4 overflow-y-auto [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]'>
        {NAV_GROUPS.map((group, idx) => (
          <div key={group.heading ?? idx} className='flex flex-col gap-0.5'>
            {group.heading && (
              <span className='mb-1 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/50'>
                {group.heading}
              </span>
            )}
            {group.items.map((item) => (
              <NavItem
                key={item.id}
                item={item}
                activeId={activeId}
                onSelect={onSelect}
                badge={badge}
              />
            ))}
          </div>
        ))}
      </div>

      <div className='mt-auto flex flex-col gap-0.5 border-t border-border/50 pt-4'>
        {BOTTOM_ITEMS.map((item) => (
          <NavItem key={item.id} item={item} activeId={activeId} onSelect={onSelect} badge={badge} />
        ))}
      </div>
    </div>
  );
}

function SearchPalette({
  query,
  onQuery,
  onClose,
  onSelect,
}: {
  query: string;
  onQuery: (value: string) => void;
  onClose: () => void;
  onSelect: (item: NavItemData) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const q = query.trim().toLowerCase();
  const results = SEARCH_ITEMS.filter((item) => !q || item.title.toLowerCase().includes(q));

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div className='absolute inset-0 z-50 flex items-start justify-center bg-background/40 px-4 pt-[15vh] backdrop-blur-sm'>
      <div className='absolute inset-0' onClick={onClose} />
      <div className='relative w-full max-w-xl overflow-hidden rounded-xl border border-border/50 bg-card shadow-2xl'>
        <div className='flex items-center border-b border-border/50 px-4'>
          <Search className='mr-3 h-[18px] w-[18px] shrink-0 text-muted-foreground/70' strokeWidth={1.5} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && results[0]) {
                e.preventDefault();
                onSelect(results[0]);
              }
            }}
            className='flex-1 bg-transparent py-4 text-[14px] text-foreground outline-none placeholder:text-muted-foreground/50'
            placeholder='Search sections…'
            aria-label='Search admin sections'
          />
          <kbd className='ml-2 hidden h-5 items-center justify-center rounded-[4px] border border-white/10 bg-white/10 px-1.5 font-mono text-[10px] font-medium text-muted-foreground/70 sm:inline-flex'>
            ESC
          </kbd>
          <button
            type='button'
            onClick={onClose}
            aria-label='Close search'
            className='ml-3 rounded-md p-1 text-muted-foreground/70 transition-colors hover:bg-white/10 hover:text-foreground'
          >
            <X className='h-[18px] w-[18px]' strokeWidth={1.5} />
          </button>
        </div>
        {results.length > 0 ? (
          <div className='max-h-80 overflow-y-auto p-2'>
            {results.map((item) => (
              <button
                key={item.id}
                type='button'
                onClick={() => onSelect(item)}
                className='flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-[13px] text-foreground/80 transition-colors hover:bg-white/5 hover:text-foreground'
              >
                <item.icon className='h-4 w-4 text-muted-foreground' strokeWidth={1.5} />
                <span>{item.title}</span>
                {item.href && (
                  <span className='ml-auto text-[11px] text-muted-foreground'>opens page</span>
                )}
              </button>
            ))}
          </div>
        ) : (
          <div className='flex flex-col items-center justify-center p-2 py-8'>
            <Command className='mb-2 h-6 w-6 text-muted-foreground/30' strokeWidth={1.5} />
            <p className='text-[13px] font-medium text-muted-foreground'>
              {q ? 'No sections match that search.' : 'Type a section name…'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

export default function AdminDashboard() {
  const auth = useAuth();
  const [{ tab, player }, setRoute] = useState(readHash);
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [live, setLive] = useState<LiveCounts | null>(null);
  const [openFeedback, setOpenFeedback] = useState<number | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 1024);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const isAdmin = !!auth.account?.isAdmin;
  const scroller = useRef<HTMLDivElement>(null);

  const go = useCallback((t: Tab, p?: string) => {
    const h = `#${t}${p ? `/${encodeURIComponent(p)}` : ''}`;
    if (window.location.hash !== h) window.history.replaceState(null, '', h);
    setRoute({ tab: t, player: p });
    setSearchOpen(false);
    setQuery('');
    scroller.current?.scrollTo({ top: 0 });
  }, []);

  const activate = (item: NavItemData) => {
    if (item.action === 'search') {
      setQuery('');
      setSearchOpen(true);
      return;
    }
    if (item.action === 'logout') {
      void auth.logout().then(() => window.location.assign('/'));
      return;
    }
    if (item.href) {
      window.location.assign(item.href);
      return;
    }
    if (item.tab) go(item.tab);
  };

  useEffect(() => {
    const on = () => setRoute(readHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuery('');
        setSearchOpen(true);
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    const pull = () => {
      void getJSON<LiveCounts>('/api/live').then((r) => active && r.ok && setLive(r.data));
    };
    pull();
    const t = setInterval(pull, 15_000);
    void getJSON<{ counts: Record<string, number> }>('/api/admin/metrics/feedback?limit=1').then(
      (r) => active && r.ok && setOpenFeedback(r.data.counts.open ?? 0),
    );
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [isAdmin]);

  if (!auth.ready) return <Centered>Loading…</Centered>;
  if (!auth.account || !isAdmin) {
    return (
      <Centered>
        <div className='flex flex-col items-center gap-3 text-center'>
          <span className='adm-mark'>
            Lined <b>Ops</b>
          </span>
          <p className='text-[var(--adm-ink-2)]'>
            {auth.account
              ? 'This console is for staff accounts.'
              : 'Sign in with a staff account to use the console.'}
          </p>
          <a href='/play' className='adm-btn'>
            ← Back to the arena
          </a>
        </div>
      </Centered>
    );
  }

  const username = auth.account.username;
  const title = TAB_TITLE[tab] ?? 'Overview';

  return (
    <div className='adm relative flex h-dvh w-full overflow-hidden bg-background text-foreground'>
      <div
        className={`h-full shrink-0 overflow-hidden border-r border-border/50 bg-card transition-all duration-300 ease-in-out ${
          sidebarOpen ? 'w-[260px] opacity-100' : 'w-0 border-none opacity-0'
        }`}
      >
        <SidebarNav
          activeId={tab}
          onSelect={activate}
          badge={{ feedback: openFeedback ?? 0 }}
        />
      </div>

      <div className='flex min-w-0 flex-1 flex-col'>
        <header className='flex h-14 shrink-0 items-center justify-between border-b border-border/50 bg-card px-4'>
          <div className='flex min-w-0 items-center gap-3'>
            <button
              type='button'
              onClick={() => setSidebarOpen(!sidebarOpen)}
              aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              className='rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground'
            >
              {sidebarOpen ? (
                <PanelLeftClose className='h-[18px] w-[18px]' strokeWidth={1.5} />
              ) : (
                <PanelLeftOpen className='h-[18px] w-[18px]' strokeWidth={1.5} />
              )}
            </button>
            <div className='flex min-w-0 items-center gap-2 text-sm text-muted-foreground'>
              <span className='hidden truncate sm:inline'>Lined Ops</span>
              <span className='hidden sm:inline'>/</span>
              <span className='truncate font-medium text-foreground'>{title}</span>
            </div>
            <span className='adm-telemetry ml-2 hidden lg:inline-flex' aria-live='polite'>
              <span className='adm-pulse' data-off={live ? undefined : ''} aria-hidden />
              <span>
                <strong>{live ? fmt(live.online) : '—'}</strong> online
              </span>
              <span>
                <strong>{live ? fmt(live.inMatch) : '—'}</strong> in match
              </span>
              <span>
                <strong>{live ? fmt(live.rooms) : '—'}</strong> rooms
              </span>
            </span>
          </div>

          <div className='flex items-center gap-2 sm:gap-3'>
            {RANGED.has(tab) && (
              <div className='hidden xl:block'>
                <Seg
                  label='Date range'
                  value={String(days) as '7' | '30' | '90'}
                  onChange={(v) => setDays(Number(v) as 7 | 30 | 90)}
                  options={[
                    { id: '7', label: '7d' },
                    { id: '30', label: '30d' },
                    { id: '90', label: '90d' },
                  ]}
                />
              </div>
            )}
            <button
              type='button'
              onClick={() => {
                setQuery('');
                setSearchOpen(true);
              }}
              className='hidden h-8 w-56 items-center gap-2 rounded-md border border-border/50 bg-background/60 px-3 text-[12px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground md:flex'
            >
              <Search className='h-4 w-4' strokeWidth={1.5} />
              <span className='flex-1 text-left'>Search sections…</span>
              <kbd className='rounded-[4px] border border-border/50 bg-white/5 px-1.5 font-mono text-[10px]'>
                ⌘K
              </kbd>
            </button>
            <button
              type='button'
              onClick={() => {
                setQuery('');
                setSearchOpen(true);
              }}
              aria-label='Search sections'
              className='rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground md:hidden'
            >
              <Search className='h-[18px] w-[18px]' strokeWidth={1.5} />
            </button>
            <div className='flex items-center gap-2'>
              <span className='hidden text-[12px] text-muted-foreground sm:inline'>{username}</span>
              <div
                className='flex h-8 w-8 items-center justify-center rounded-full border border-primary/20 bg-primary/10 text-[12px] font-semibold text-primary'
                title={`Signed in as ${username}`}
              >
                {username.charAt(0).toUpperCase()}
              </div>
            </div>
          </div>
        </header>

        <main
          ref={scroller}
          className='min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-8 md:py-8 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]'
          id={`panel-${tab}`}
          role='tabpanel'
          aria-label={title}
        >
          {RANGED.has(tab) && (
            <div className='mb-4 flex justify-end xl:hidden'>
              <Seg
                label='Date range'
                value={String(days) as '7' | '30' | '90'}
                onChange={(v) => setDays(Number(v) as 7 | 30 | 90)}
                options={[
                  { id: '7', label: '7d' },
                  { id: '30', label: '30d' },
                  { id: '90', label: '90d' },
                ]}
              />
            </div>
          )}
          <div className='mx-auto max-w-[1440px]'>
            {tab === 'overview' && <OverviewTab days={days} live={live} onOpen={(t) => go(t)} />}
            {tab === 'engagement' && <EngagementTab days={days} />}
            {tab === 'economy' && <EconomyTab days={days} />}
            {tab === 'retention' && <RetentionTab />}
            {tab === 'matches' && <MatchesTab />}
            {tab === 'players' && <PlayersTab onOpen={(t, p) => go(t, p)} />}
            {tab === 'anticheat' && <AnticheatTab onOpen={(p) => go('players', p)} />}
            {tab === 'live' && <LiveMatchesTab />}
            {tab === 'servers' && <ServersTab />}
            {tab === 'items' && (
              <AdminItemsTab
                key={player ?? ''}
                initialPlayer={player}
                onGrant={(p) => go('grant', p)}
              />
            )}
            {tab === 'grant' && (
              <AdminGrantTab
                key={player ?? ''}
                initialPlayer={player}
                onInventory={(p) => go('items', p)}
              />
            )}
            {tab === 'staff' && <AdminStaffTab key={player ?? ''} initialPlayer={player} />}
            {tab === 'edge' && <EdgeTab />}
            {tab === 'bans' && <AdminBansTab key={player ?? ''} initialPlayer={player} />}
            {tab === 'analysis' && (
              <AnalysisTab
                key={player ?? ''}
                initialPlayer={player}
                onBan={(p) => go('bans', p)}
              />
            )}
            {tab === 'codes' && <AdminCodesTab />}
            {tab === 'gifts' && <AdminGiftsTab key={player ?? ''} initialPlayer={player} />}
            {tab === 'tickets' && <TicketsTab />}
            {tab === 'feedback' && <FeedbackTab onCounts={setOpenFeedback} />}
            {tab === 'update' && <AdminUpdateTab />}
          </div>
        </main>
      </div>

      {searchOpen && (
        <SearchPalette
          query={query}
          onQuery={setQuery}
          onClose={() => setSearchOpen(false)}
          onSelect={(item) => {
            setSearchOpen(false);
            setQuery('');
            activate(item);
          }}
        />
      )}
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className='adm flex min-h-screen items-center justify-center text-sm'>{children}</div>;
}
