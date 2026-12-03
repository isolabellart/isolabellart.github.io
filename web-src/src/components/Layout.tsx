import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import {
  FileText,
  Search,
  Bell,
  Mail,
  Bookmark,
  Settings,
  User,
  Smartphone,
  LogOut,
  LogIn,
  Cpu,
  Radio,
  MoreHorizontal,
  TrendingUp,
  ShoppingBag,
  Video,
  Users,
} from 'lucide-react'
import {
  ANDROID_APP_URL,
  DEFAULT_BLOSSOM_PRIMARY,
  FIREWISP_RELAY,
} from '../lib/constants'
import { useAuthStore } from '../lib/store/useAuthStore'
import { useNostrStore } from '../lib/store/useNostrStore'
import { Avatar } from './Avatar'
import { AuthModal } from './AuthModal'
import { ThemeToggle } from './ThemeToggle'
import { useSettingsStore } from '../lib/store/useSettingsStore'
import { t } from '../lib/i18n'
import { useGroupStore } from '../lib/store/useGroupStore'
import { evaluateNoteSpam, isTopLevelNote } from '../lib/nostr/spamFilter'

export function Layout({ children }: { children: ReactNode }) {
  const pubkey = useAuthStore((s) => s.pubkey)
  const language = useSettingsStore((s) => s.language)
  const location = useLocation()
  const notificationIds = useNostrStore((s) => s.notificationIds)
  const dms = useNostrStore((s) => s.dms)
  const groupRooms = useGroupStore((s) => s.rooms)
  const trendingFeedIds = useNostrStore((s) => s.trendingFeedIds)
  const events = useNostrStore((s) => s.events)
  const profiles = useNostrStore((s) => s.profiles)
  const deletedEventIds = useNostrStore((s) => s.deletedEventIds)
  const follows = useNostrStore((s) => s.follows)
  const isEventMuted = useNostrStore((s) => s.isEventMuted)
  const subscribeFeed = useNostrStore((s) => s.subscribeFeed)
  const activeFeedTab = useNostrStore((s) => s.activeFeedTab)
  const setActiveFeedTab = useNostrStore((s) => s.setActiveFeedTab)
  const [readNotificationIds, setReadNotificationIds] = useState<string[]>([])
  const [readDmIds, setReadDmIds] = useState<string[]>([])
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const notificationReadKey = pubkey ? `postilla_web_read_notifications_v1_${pubkey}` : ''
  const dmReadKey = pubkey ? `postilla_web_read_dms_v1_${pubkey}` : ''

  useEffect(() => {
    if (!pubkey) {
      setReadNotificationIds([])
      setReadDmIds([])
      return
    }
    try {
      const notifications = localStorage.getItem(notificationReadKey)
      const messages = localStorage.getItem(dmReadKey)
      const parsedNotifications = notifications ? JSON.parse(notifications) as unknown : []
      const parsedMessages = messages ? JSON.parse(messages) as unknown : []
      setReadNotificationIds(Array.isArray(parsedNotifications) ? parsedNotifications.filter((id): id is string => typeof id === 'string') : [])
      setReadDmIds(Array.isArray(parsedMessages) ? parsedMessages.filter((id): id is string => typeof id === 'string') : [])
    } catch {
      setReadNotificationIds([])
      setReadDmIds([])
    }
  }, [pubkey, notificationReadKey, dmReadKey])

  useEffect(() => {
    if (!pubkey || location.pathname !== '/notifications') return
    const next = [...new Set([...readNotificationIds, ...notificationIds])].slice(-600)
    const changed = next.length !== readNotificationIds.length || next.some((id, index) => id !== readNotificationIds[index])
    if (!changed) return
    setReadNotificationIds(next)
    try { localStorage.setItem(notificationReadKey, JSON.stringify(next)) } catch { /* browser storage may be unavailable */ }
  }, [location.pathname, pubkey, notificationIds, readNotificationIds, notificationReadKey])

  useEffect(() => {
    if (!pubkey || location.pathname !== '/messages') return
    const incoming = dms.filter((message) => message.senderPubkey !== pubkey.toLowerCase()).map((message) => message.id)
    const next = [...new Set([...readDmIds, ...incoming])].slice(-600)
    const changed = next.length !== readDmIds.length || next.some((id, index) => id !== readDmIds[index])
    if (!changed) return
    setReadDmIds(next)
    try { localStorage.setItem(dmReadKey, JSON.stringify(next)) } catch { /* browser storage may be unavailable */ }
  }, [location.pathname, pubkey, dms, readDmIds, dmReadKey])

  useEffect(() => {
    if (location.pathname === '/' && activeFeedTab === 'trending') return
    return subscribeFeed('trending')
  }, [location.pathname, activeFeedTab, subscribeFeed])

  const trendingPosts = useMemo(() => {
    const followSet = new Set(follows.map((follow) => follow.toLowerCase()))
    const seenContentAuthors = new Map<string, Set<string>>()
    const authorCounts = new Map<string, number>()
    const selected = []
    for (const id of trendingFeedIds) {
      const event = events[id]
      if (!event || event.kind !== 1 || deletedEventIds[id] || isEventMuted(event) || !isTopLevelNote(event)) continue
      const verdict = evaluateNoteSpam(event, {
        myPubkey: pubkey,
        follows: followSet,
        seenContentAuthors,
        authorCounts,
        maxPerAuthor: 1,
      })
      if (verdict.isSpam) continue
      selected.push(event)
      if (selected.length === 4) break
    }
    return selected
  }, [trendingFeedIds, events, deletedEventIds, isEventMuted, follows, pubkey])

  const unreadNotifications = notificationIds.filter((id) => !readNotificationIds.includes(id)).length
  const unreadDms = dms.filter((message) => message.senderPubkey !== pubkey?.toLowerCase() && !readDmIds.includes(message.id)).length
  const unreadGroups = Object.values(groupRooms).reduce((total, room) => total + room.unreadCount, 0)
  const method = useAuthStore((s) => s.method)
  const openAuthModal = useAuthStore((s) => s.openAuthModal)
  const logout = useAuthStore((s) => s.logout)
  const profile = useNostrStore((s) => (pubkey ? s.profiles[pubkey] : undefined))
  const relayStatuses = useNostrStore((s) => s.relayStatuses)
  const powBusyMessage = useNostrStore((s) => s.powBusyMessage)
  const toastMessage = useNostrStore((s) => s.toastMessage)
  const setToast = useNostrStore((s) => s.setToast)

  const connectedCount = Object.values(relayStatuses).filter((s) => s === 'connected').length
  const totalCount = Math.max(Object.keys(relayStatuses).length, 1)

  const navItems = [
    { to: '/', label: t(language, 'feed'), icon: null, dot: true, end: true, badge: 0 },
    ...(pubkey ? [{ to: `/p/${pubkey}`, label: t(language, 'profile'), icon: User, badge: 0 }] : []),
    { to: '/notifications', label: t(language, 'notifications'), icon: Bell, badge: unreadNotifications },
    { to: '/messages', label: t(language, 'messages'), icon: Mail, badge: unreadDms },
    { to: '/articles', label: t(language, 'articles'), icon: FileText, badge: 0 },
    { to: '/marketplace', label: t(language, 'marketplace'), icon: ShoppingBag, badge: 0 },
    { to: '/videos', label: t(language, 'videos'), icon: Video, badge: 0 },
    { to: '/groups', label: t(language, 'groups'), icon: Users, badge: unreadGroups },
    { to: '/bookmarks', label: t(language, 'bookmarks'), icon: Bookmark, badge: 0 },
    { to: '/search', label: t(language, 'search'), icon: Search, badge: 0 },
    { to: '/settings', label: t(language, 'settings'), icon: Settings, badge: 0 },
  ]
  const mobilePrimaryItems = navItems.filter(({ to }) => ['/', '/notifications', '/messages', '/search'].includes(to))
  const mobileOverflowItems = navItems.filter(({ to }) => !['/', '/notifications', '/messages', '/search'].includes(to))

  return (
    <div className="min-h-screen bg-[var(--postilla-bg)] text-[var(--postilla-text)] flex justify-center">
      <div className="w-full max-w-6xl flex min-h-screen">
        {/* Left Sidebar (desktop) */}
        <aside className="hidden md:flex flex-col w-60 shrink-0 border-r border-[var(--postilla-border)] px-3 py-4 sticky top-0 h-screen justify-between">
          <div>
            <Link to="/" className="flex items-center gap-2.5 px-3 py-2 mb-4">
              <img src={import.meta.env.BASE_URL + "postilla-mark.svg"} alt="Postilla" className="h-10 w-10 rounded-xl" />
              <div>
                <img src={import.meta.env.BASE_URL + "postilla-wordmark-light.svg"} alt="Postilla" className="postilla-wordmark-light h-6 w-auto" />
                <img src={import.meta.env.BASE_URL + "postilla-wordmark-dark.svg"} alt="Postilla" className="postilla-wordmark-dark h-6 w-auto" />
              </div>
            </Link>

            <nav className="space-y-1">
              {navItems.map(({ to, label, icon: Icon, dot, end, badge }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  className={({ isActive }) =>
                    `flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition ${
                      isActive
                        ? 'bg-[var(--postilla-accent)]/15 text-[var(--postilla-accent)] border border-[var(--postilla-accent)]/25'
                        : 'text-[var(--postilla-secondary)] hover:bg-white/5 hover:text-white'
                    }`
                  }
                >
                  {dot ? (
                    <span aria-hidden="true" className="w-4 h-4 rounded-full bg-[var(--postilla-accent)] shrink-0" />
                  ) : Icon ? (
                    <Icon className="w-4 h-4" />
                  ) : null}
                  <span className="min-w-0 flex-1">{label}</span>
                  {badge > 0 && (
                    <span aria-label={`${badge} unread`} className="min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--postilla-accent)] text-[#1B1916] text-[10px] font-bold flex items-center justify-center">
                      {badge > 99 ? '99+' : badge}
                    </span>
                  )}
                </NavLink>
              ))}
            </nav>

            <div className="mt-5 px-2 space-y-3">
              <ThemeToggle />
              <a
                href={ANDROID_APP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-[var(--postilla-inset)] border border-[var(--postilla-border)] hover:border-[var(--postilla-accent)]/50 transition"
              >
                <Smartphone className="w-4 h-4 text-[var(--postilla-accent)] shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">{t(language, 'getAndroidApp')}</div>
                  <div className="text-[11px] text-[var(--postilla-secondary)] truncate">
                    Direct APK &amp; Zapstore
                  </div>
                </div>
              </a>
            </div>
          </div>

          <div className="pt-3 border-t border-[var(--postilla-border)]">
            {pubkey ? (
              <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-xl bg-[var(--postilla-surface)]">
                <Link to={`/p/${pubkey}`} className="flex items-center gap-2 min-w-0">
                  <Avatar
                    src={profile?.picture}
                    pubkey={pubkey}
                    name={profile?.display_name || profile?.name}
                    size="sm"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">
                      {profile?.display_name || profile?.name || `${pubkey.slice(0, 10)}…`}
                    </div>
                    <div className="text-[10px] text-[var(--postilla-secondary)] uppercase">{method}</div>
                  </div>
                </Link>
                <button
                  onClick={logout}
                  title={t(language, 'signOut')}
                  className="p-1.5 rounded-lg text-[var(--postilla-secondary)] hover:text-red-400 hover:bg-white/5 cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                onClick={openAuthModal}
                className="w-full py-2.5 rounded-xl ember-gradient hover:opacity-95 text-white font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogIn className="w-4 h-4" />
                {t(language, 'signIn')}
              </button>
            )}
          </div>
        </aside>

        {/* Main Center Column */}
        <main className="flex-1 min-w-0 border-r border-[var(--postilla-border)] pb-20 md:pb-6">
          {/* Mobile top bar */}
          <header className="md:hidden sticky top-0 z-30 bg-[var(--postilla-bg)]/90 backdrop-blur-md border-b border-[var(--postilla-border)] px-4 py-2.5 flex items-center justify-between">
            <Link to="/" className="flex items-center gap-2">
              <img src={import.meta.env.BASE_URL + "postilla-mark.svg"} alt="Postilla" className="h-7 w-7 rounded-lg" />
              <img src={import.meta.env.BASE_URL + "postilla-wordmark-light.svg"} alt="Postilla" className="postilla-wordmark-light h-5 w-auto" />
              <img src={import.meta.env.BASE_URL + "postilla-wordmark-dark.svg"} alt="Postilla" className="postilla-wordmark-dark h-5 w-auto" />
            </Link>
            <div className="flex items-center gap-2">
              <ThemeToggle compact />
              <a
                href={ANDROID_APP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1 rounded-lg bg-[var(--postilla-inset)] border border-[var(--postilla-border-strong)] text-xs text-[var(--postilla-accent)] flex items-center gap-1"
              >
                <Smartphone className="w-3.5 h-3.5" />
                App
              </a>
              {pubkey ? (
                <Link to={`/p/${pubkey}`}>
                  <Avatar
                    src={profile?.picture}
                    pubkey={pubkey}
                    name={profile?.display_name || profile?.name}
                    size="sm"
                  />
                </Link>
              ) : (
                <button
                  onClick={openAuthModal}
                  className="px-3 py-1 rounded-lg bg-[var(--postilla-accent)] text-xs font-semibold cursor-pointer"
                >
                  Sign In
                </button>
              )}
            </div>
          </header>

          {children}
        </main>

        {/* Right Info Sidebar (large desktop) */}
        <aside className="hidden lg:flex flex-col w-72 shrink-0 px-4 py-4 gap-4 sticky top-0 h-screen overflow-y-auto">
          <div className="p-4 rounded-2xl bg-[var(--postilla-surface)] border border-[var(--postilla-border)]">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--postilla-secondary)] flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5 text-[var(--postilla-accent)]" />
                {t(language, 'relayNetwork')}
              </span>
              <span className="text-xs text-emerald-400 font-medium">
                {connectedCount}/{totalCount} {t(language, 'live')}
              </span>
            </div>
            <div className="text-xs text-[var(--postilla-secondary)] space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="truncate font-mono text-[11px]">{t(language, 'relayConnections')}</span>
                <span
                  className={`w-2 h-2 rounded-full ${
                    connectedCount > 0 ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                />
              </div>
              <p className="text-[11px] text-[var(--postilla-secondary)] leading-relaxed">
                {t(language, 'relayDescription')}{' '}
                <span className="font-mono text-[var(--postilla-secondary)]">
                  {DEFAULT_BLOSSOM_PRIMARY.replace('https://', '')}
                </span>{' '}
                (configurable in Settings).
              </p>
            </div>
          </div>

          <section className="p-4 rounded-2xl bg-[var(--postilla-surface)] border border-[var(--postilla-border)] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold text-sm flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-[var(--postilla-accent)]" />
                {t(language, 'trending')}
              </h3>
              <Link
                to="/"
                onClick={() => setActiveFeedTab('trending')}
                className="text-xs text-[var(--postilla-accent)] hover:underline"
              >
                {t(language, 'openTrending')}
              </Link>
            </div>
            {trendingPosts.length > 0 ? (
              <div className="divide-y divide-[var(--postilla-border)]">
                {trendingPosts.map((event) => {
                  const author = profiles[event.pubkey]
                  return (
                    <Link
                      key={event.id}
                      to={`/e/${event.id}`}
                      className="block py-2.5 first:pt-0 last:pb-0 space-y-1 hover:opacity-80"
                    >
                      <span className="text-xs font-semibold text-[var(--postilla-text)]">
                        {author?.display_name || author?.name || `${event.pubkey.slice(0, 8)}…`}
                      </span>
                      <p className="text-xs text-[var(--postilla-secondary)] leading-relaxed line-clamp-3 break-words">
                        {event.content.trim().slice(0, 150)}
                      </p>
                    </Link>
                  )
                })}
              </div>
            ) : (
              <p className="text-xs text-[var(--postilla-secondary)] leading-relaxed">
                {t(language, 'trendingEmpty')}
              </p>
            )}
          </section>

          <footer className="text-[11px] text-[#6f6d66] px-1 space-y-1">
            <div>Zero analytics · Zero trackers · Zero Google Sign-In</div>
            <div>
              Relay: <span className="font-mono">{FIREWISP_RELAY.replace('wss://', '')}</span>
            </div>
          </footer>
        </aside>
      </div>

      {/* Mobile overflow menu: the bottom bar stays compact, every section remains reachable. */}
      {mobileMenuOpen && (
        <>
          <button
            type="button"
            aria-label={t(language, 'closeMenu')}
            onClick={() => setMobileMenuOpen(false)}
            className="md:hidden fixed inset-0 z-40 bg-black/25"
          />
          <div className="md:hidden fixed bottom-[64px] inset-x-3 z-50 grid grid-cols-2 gap-1.5 p-3 rounded-2xl bg-[var(--postilla-surface)] border border-[var(--postilla-border-strong)] shadow-2xl">
            {mobileOverflowItems.map(({ to, label, icon: Icon, dot, badge }) => (
              <NavLink
                key={to}
                to={to}
                onClick={() => setMobileMenuOpen(false)}
                className={({ isActive }) => `flex items-center gap-2.5 min-w-0 px-3 py-2.5 rounded-xl text-sm font-medium ${isActive ? 'bg-[var(--postilla-accent)]/15 text-[var(--postilla-accent)]' : 'text-[var(--postilla-secondary)] hover:bg-white/5'}`}
              >
                {dot ? <span aria-hidden="true" className="w-4 h-4 rounded-full bg-[var(--postilla-accent)] shrink-0" /> : Icon ? <Icon className="w-4 h-4 shrink-0" /> : null}
                <span className="truncate flex-1">{label}</span>
                {badge > 0 && <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--postilla-accent)] text-[#1B1916] text-[10px] font-bold flex items-center justify-center">{badge > 99 ? '99+' : badge}</span>}
              </NavLink>
            ))}
          </div>
        </>
      )}

      {/* Compact mobile navigation */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-50 bg-[var(--postilla-bg)]/95 backdrop-blur-md border-t border-[var(--postilla-border)] grid grid-cols-5 py-2">
        {mobilePrimaryItems.map(({ to, label, icon: Icon, dot, end, badge }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) => `flex flex-col items-center justify-center gap-0.5 min-w-0 text-[10px] ${isActive ? 'text-[var(--postilla-accent)]' : 'text-[var(--postilla-secondary)]'}`}
          >
            <span className="relative">
              {dot ? <span aria-hidden="true" className="block w-5 h-5 rounded-full bg-[var(--postilla-accent)]" /> : Icon ? <Icon className="w-5 h-5" /> : null}
              {badge > 0 && <span aria-label={`${badge} unread`} className="absolute -top-1.5 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-[var(--postilla-accent)] text-[#1B1916] text-[9px] font-bold flex items-center justify-center">{badge > 99 ? '99+' : badge}</span>}
            </span>
            <span className="truncate max-w-full px-1">{label}</span>
          </NavLink>
        ))}
        <button
          type="button"
          aria-expanded={mobileMenuOpen}
          onClick={() => setMobileMenuOpen((open) => !open)}
          className={`flex flex-col items-center justify-center gap-0.5 min-w-0 text-[10px] ${mobileMenuOpen ? 'text-[var(--postilla-accent)]' : 'text-[var(--postilla-secondary)]'}`}
        >
          <MoreHorizontal className="w-5 h-5" />
          <span>{t(language, 'more')}</span>
        </button>
      </nav>

      {/* PoW Mining Status Pill */}
      {powBusyMessage && (
        <div className="fixed bottom-16 md:bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[var(--postilla-surface)] border border-[var(--postilla-accent)]/40 shadow-xl flex items-center gap-2 text-xs text-[var(--postilla-accent)]">
          <Cpu className="w-4 h-4 animate-pulse" />
          {powBusyMessage}
        </div>
      )}

      {/* Toast Notification */}
      {toastMessage && !powBusyMessage && (
        <button
          onClick={() => setToast(null)}
          className="fixed bottom-16 md:bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl bg-[#1a1c24] border border-[var(--postilla-border)] shadow-xl text-xs text-[var(--postilla-text)] hover:border-[var(--postilla-accent)] cursor-pointer"
        >
          {toastMessage}
        </button>
      )}

      <AuthModal />
    </div>
  )
}
