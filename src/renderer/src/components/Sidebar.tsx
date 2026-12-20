import {
  Network,
  BookOpen,
  Library,
  LogOut,
  MapPin,
  MessagesSquare,
  Settings,
  Shield,
  Users,
  CalendarClock,
  Inbox,
  Brain,
  LayoutDashboard,
  Feather,
  UserRound,
  Spline,
  PanelLeftClose,
  PanelLeftOpen,
  Images,
  Search,
  Map as MapIcon,
  CalendarDays,
  Megaphone,
  type LucideIcon
} from 'lucide-react'
import type { CSSProperties } from 'react'
import type { OpenUniverseInfo } from '@shared/types'
import { monogramHue } from '../format'

export type View =
  | 'library'
  | 'personas'
  | 'universe'
  | 'narrator'
  | 'chats'
  | 'review'
  | 'memory'
  | 'timeline'
  | 'web'
  | 'map'
  | 'calendar'
  | 'rumours'
  | 'gallery'
  | 'settings'

/** The World memory tabs that have their own sidebar shortcut. */
export type MemoryShortcut = 'characters' | 'locations' | 'factions' | 'lore' | 'threads'

interface SidebarProps {
  /** Show only the icons, to give the screen more room. */
  collapsed: boolean
  onToggleCollapsed: () => void
  view: View
  onNavigate: (view: View) => void
  openUniverse: OpenUniverseInfo | null
  onCloseUniverse: () => void
  /** Suggestions waiting in Memory review. */
  pendingCount: number
  /** The World memory tab that is showing, so its shortcut can be highlighted. */
  memoryTab: string
  /** Opens World memory at one tab. */
  onOpenMemoryTab: (tab: MemoryShortcut) => void
  /** Opens the Ctrl+K "Jump to" box. */
  onOpenPalette: () => void
}

// Shortcuts into the world editor (World memory), one per main kind of thing.
const WORLD_SHORTCUTS: Array<{ label: string; icon: LucideIcon; tab: MemoryShortcut }> = [
  { label: 'Characters', icon: Users, tab: 'characters' },
  { label: 'Locations', icon: MapPin, tab: 'locations' },
  { label: 'Factions', icon: Shield, tab: 'factions' },
  { label: 'Lore', icon: BookOpen, tab: 'lore' },
  { label: 'Story threads', icon: Spline, tab: 'threads' }
]

// Sections that later milestones will build. Shown greyed out so the layout is settled now.
const FUTURE_SECTIONS: Array<{ label: string; icon: LucideIcon }> = []

export function Sidebar({
  collapsed,
  onToggleCollapsed,
  view,
  onNavigate,
  openUniverse,
  onCloseUniverse,
  pendingCount,
  memoryTab,
  onOpenMemoryTab,
  onOpenPalette
}: SidebarProps) {
  const shortcutActive = view === 'memory' && WORLD_SHORTCUTS.some((s) => s.tab === memoryTab)
  return (
    <nav className={`sidebar${collapsed ? ' collapsed' : ''}`}>
      <div className="sidebar-brand">
        <div className="brand-mark">W</div>
        <span className="sidebar-brand-name">Worldkeeper</span>
      </div>

      <div className="sidebar-section">
        <NavItem icon={Library} label="Library" active={view === 'library'} onClick={() => onNavigate('library')} />
        <NavItem icon={UserRound} label="Personas" active={view === 'personas'} onClick={() => onNavigate('personas')} />
      </div>

      {openUniverse && (
        <div className="sidebar-section">
          <div className="sidebar-universe" title={openUniverse.name}>
            <div className="monogram small" style={{ '--hue': monogramHue(openUniverse.id) } as CSSProperties}>
              {openUniverse.name.charAt(0).toUpperCase()}
            </div>
            <span className="sidebar-universe-name" title={openUniverse.name}>
              {openUniverse.name}
            </span>
          </div>
          <NavItem
            icon={LayoutDashboard}
            label="Overview"
            active={view === 'universe'}
            onClick={() => onNavigate('universe')}
          />
          <NavItem
            icon={Feather}
            label="Narrator"
            active={view === 'narrator'}
            onClick={() => onNavigate('narrator')}
          />
          <NavItem
            icon={MessagesSquare}
            label="Conversations"
            active={view === 'chats'}
            onClick={() => onNavigate('chats')}
          />
          <NavItem
            icon={Inbox}
            label="Memory review"
            active={view === 'review'}
            onClick={() => onNavigate('review')}
            badge={pendingCount > 0 ? String(pendingCount) : undefined}
            badgeAccent
          />
          <NavItem
            icon={Brain}
            label="World memory"
            active={view === 'memory' && !shortcutActive}
            onClick={() => onNavigate('memory')}
          />
          {WORLD_SHORTCUTS.map((s) => (
            <NavItem
              key={s.tab}
              icon={s.icon}
              label={s.label}
              active={view === 'memory' && memoryTab === s.tab}
              onClick={() => onOpenMemoryTab(s.tab)}
            />
          ))}
          <NavItem
            icon={CalendarClock}
            label="Timeline"
            active={view === 'timeline'}
            onClick={() => onNavigate('timeline')}
          />
          <NavItem icon={Network} label="Relationship web" active={view === 'web'} onClick={() => onNavigate('web')} />
          <NavItem icon={MapIcon} label="Map" active={view === 'map'} onClick={() => onNavigate('map')} />
          <NavItem icon={CalendarDays} label="Calendar" active={view === 'calendar'} onClick={() => onNavigate('calendar')} />
          <NavItem icon={Megaphone} label="Rumours" active={view === 'rumours'} onClick={() => onNavigate('rumours')} />
          <NavItem icon={Images} label="CG gallery" active={view === 'gallery'} onClick={() => onNavigate('gallery')} />
          {FUTURE_SECTIONS.map((section) => (
            <NavItem key={section.label} icon={section.icon} label={section.label} disabled badge="Soon" />
          ))}
        </div>
      )}

      <div className="sidebar-spacer" />

      <div className="sidebar-section">
        <NavItem icon={Search} label="Jump to…" badge="Ctrl K" onClick={onOpenPalette} />
        {openUniverse && <NavItem icon={LogOut} label="Close universe" onClick={onCloseUniverse} />}
        <NavItem icon={Settings} label="Settings" active={view === 'settings'} onClick={() => onNavigate('settings')} />
        <NavItem
          icon={collapsed ? PanelLeftOpen : PanelLeftClose}
          label={collapsed ? 'Show the full menu' : 'Shrink menu'}
          onClick={onToggleCollapsed}
        />
      </div>
    </nav>
  )
}

interface NavItemProps {
  icon: LucideIcon
  label: string
  active?: boolean
  disabled?: boolean
  badge?: string
  /** Highlight the badge (for counts that need attention). */
  badgeAccent?: boolean
  onClick?: () => void
}

function NavItem({ icon: Icon, label, active, disabled, badge, badgeAccent, onClick }: NavItemProps) {
  return (
    <button
      className={`nav-item${active ? ' active' : ''}`}
      disabled={disabled}
      onClick={onClick}
      title={disabled ? 'Coming in a later milestone' : label}
    >
      <Icon size={16} strokeWidth={1.75} />
      <span className="nav-label">{label}</span>
      {badge && <span className={`nav-badge${badgeAccent ? ' accent' : ''}`}>{badge}</span>}
    </button>
  )
}
