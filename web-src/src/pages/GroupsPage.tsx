import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  ArrowLeft, Copy, DoorOpen, Lock, MessageCircle, Plus, Search, Send,
  Shield, Trash2, UserPlus, Users, X,
} from 'lucide-react'
import { useAuthStore } from '../lib/store/useAuthStore'
import { useNostrStore } from '../lib/store/useNostrStore'
import { useSettingsStore } from '../lib/store/useSettingsStore'
import { useGroupStore, type GroupMessage, type GroupRoom } from '../lib/store/useGroupStore'
import { groupKey, parseGroupIdentifier, makeInviteLink, DEFAULT_COMMUNITY_RELAY } from '../lib/nostr/nip29'
import { t } from '../lib/i18n'
import { Avatar } from '../components/Avatar'

function ShortKey({ value }: { value: string }) {
  return <span className="font-mono text-xs">{value.slice(0, 10)}…{value.slice(-6)}</span>
}

function GroupCard({
  room,
  onOpen,
  language,
}: {
  room: GroupRoom
  onOpen: () => void
  language: ReturnType<typeof useSettingsStore.getState>['language']
}) {
  const title = room.metadata?.name || room.groupId
  return (
    <button
      type="button"
      onClick={onOpen}
      className="w-full text-left rounded-2xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] hover:border-[var(--postilla-accent)]/60 p-4 transition"
    >
      <div className="flex items-start gap-3">
        <div className="h-11 w-11 rounded-xl bg-[var(--postilla-inset)] flex items-center justify-center shrink-0">
          {room.metadata?.picture
            ? <img src={room.metadata.picture} alt="" className="h-11 w-11 rounded-xl object-cover" />
            : <Users className="h-5 w-5 text-[var(--postilla-accent)]" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-semibold truncate">{title}</span>
            {room.metadata?.isPrivate && <Lock className="h-3.5 w-3.5 text-[var(--postilla-secondary)] shrink-0" />}
            {room.unreadCount > 0 && (
              <span className="ml-auto min-w-5 h-5 px-1 rounded-full bg-[var(--postilla-accent)] text-[#1B1916] text-[10px] font-bold flex items-center justify-center">
                {room.unreadCount > 99 ? '99+' : room.unreadCount}
              </span>
            )}
          </div>
          <p className="text-xs text-[var(--postilla-secondary)] mt-1 line-clamp-2">
            {room.metadata?.about || t(language, 'noDescription')}
          </p>
          <div className="flex flex-wrap gap-3 mt-3 text-[11px] text-[var(--postilla-secondary)]">
            <span className="flex items-center gap-1"><Users className="w-3 h-3" />{room.members.length || '—'} {t(language, 'members').toLowerCase()}</span>
            <span className="font-mono truncate">{room.relayUrl.replace(/^wss?:\/\//, '')}</span>
          </div>
        </div>
      </div>
    </button>
  )
}

export function GroupsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const pubkey = useAuthStore((state) => state.pubkey)
  const openAuthModal = useAuthStore((state) => state.openAuthModal)
  const language = useSettingsStore((state) => state.language)
  const profiles = useNostrStore((state) => state.profiles)

  const rooms = useGroupStore((state) => state.rooms)
  const discoveredGroups = useGroupStore((state) => state.discoveredGroups)
  const discoveryLoading = useGroupStore((state) => state.discoveryLoading)
  const loadingGroups = useGroupStore((state) => state.loadingGroups)
  const storeError = useGroupStore((state) => state.error)
  const loadJoinedGroups = useGroupStore((state) => state.loadJoinedGroups)
  const subscribeGroup = useGroupStore((state) => state.subscribeGroup)
  const setActiveGroup = useGroupStore((state) => state.setActiveGroup)
  const markRead = useGroupStore((state) => state.markRead)
  const addGroup = useGroupStore((state) => state.addGroup)
  const joinGroup = useGroupStore((state) => state.joinGroup)
  const createGroup = useGroupStore((state) => state.createGroup)
  const sendMessage = useGroupStore((state) => state.sendMessage)
  const leaveGroup = useGroupStore((state) => state.leaveGroup)
  const deleteGroup = useGroupStore((state) => state.deleteGroup)
  const updateMetadata = useGroupStore((state) => state.updateMetadata)
  const inviteMember = useGroupStore((state) => state.inviteMember)
  const removeMember = useGroupStore((state) => state.removeMember)
  const createInvite = useGroupStore((state) => state.createInvite)
  const discover = useGroupStore((state) => state.discover)

  const relayParam = searchParams.get('relay')
  const idParam = searchParams.get('id')
  const activeKey = relayParam && idParam ? groupKey(relayParam, idParam) : null
  const room = activeKey ? rooms[activeKey] : undefined

  const [tab, setTab] = useState<'joined' | 'discover'>('joined')
  const [identifier, setIdentifier] = useState('')
  const [showJoin, setShowJoin] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState('')
  const [replyTarget, setReplyTarget] = useState<GroupMessage | null>(null)

  const [newName, setNewName] = useState('')
  const [newAbout, setNewAbout] = useState('')
  const [newRelay, setNewRelay] = useState(DEFAULT_COMMUNITY_RELAY)
  const [newPrivate, setNewPrivate] = useState(false)
  const [newClosed, setNewClosed] = useState(false)
  const [newRestricted, setNewRestricted] = useState(false)
  const [newHidden, setNewHidden] = useState(false)

  const [editName, setEditName] = useState('')
  const [editAbout, setEditAbout] = useState('')
  const [memberPubkey, setMemberPubkey] = useState('')
  const [memberRole, setMemberRole] = useState('admin')
  const [inviteLink, setInviteLink] = useState<string | null>(null)

  useEffect(() => {
    if (pubkey) void loadJoinedGroups(pubkey)
  }, [pubkey, loadJoinedGroups])

  useEffect(() => {
    if (!activeKey || !relayParam || !idParam) {
      setActiveGroup(null)
      setReplyTarget(null)
      return
    }
    subscribeGroup(relayParam, idParam)
    setActiveGroup(activeKey)
    markRead(relayParam, idParam)
    setReplyTarget(null)
    return () => setActiveGroup(null)
  }, [activeKey, relayParam, idParam, subscribeGroup, setActiveGroup, markRead])

  useEffect(() => {
    if (room) {
      setEditName(room.metadata?.name ?? '')
      setEditAbout(room.metadata?.about ?? '')
    }
  }, [activeKey, room?.metadata?.name, room?.metadata?.about])

  const joinedRooms = useMemo(
    () => Object.values(rooms).sort((a, b) => b.lastMessageAt - a.lastMessageAt),
    [rooms],
  )
  const isAdmin = Boolean(pubkey && room?.admins.some((admin) => admin.pubkey === pubkey.toLowerCase()))
  const isMember = Boolean(pubkey && room?.members.includes(pubkey.toLowerCase()))
  const canWrite = Boolean(pubkey && (!room?.metadata?.isRestricted || isMember || isAdmin))
  const openRoom = (relayUrl: string, groupId: string) => {
    setStatus(null)
    setSearchParams({ relay: relayUrl, id: groupId })
  }
  const closeRoom = () => {
    setSearchParams({})
    setStatus(null)
  }

  const submitAddGroup = async () => {
    const parsed = parseGroupIdentifier(identifier)
    if (!parsed) {
      setStatus('Enter a valid NIP-29 group link: wss://relay.example\'group-id')
      return
    }
    setBusy(true)
    setStatus(null)
    try {
      await joinGroup(parsed.relayUrl, parsed.groupId, parsed.inviteCode)
      setIdentifier('')
      setShowJoin(false)
      openRoom(parsed.relayUrl, parsed.groupId)
      setStatus(t(language, 'groupJoined'))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const submitCreateGroup = async () => {
    if (!newName.trim()) {
      setStatus('Enter a group name.')
      return
    }
    setBusy(true)
    setStatus(null)
    try {
      const groupId = await createGroup(newRelay, {
        name: newName.trim(),
        about: newAbout,
        isPrivate: newPrivate,
        isClosed: newClosed,
        isRestricted: newRestricted,
        isHidden: newHidden,
      })
      setShowCreate(false)
      setNewName('')
      setNewAbout('')
      openRoom(newRelay, groupId)
      setStatus(t(language, 'groupCreated'))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const submitMessage = async () => {
    if (!room || !draft.trim()) return
    setBusy(true)
    setStatus(null)
    try {
      await sendMessage(room.relayUrl, room.groupId, draft, replyTarget ?? undefined)
      setDraft('')
      setReplyTarget(null)
      markRead(room.relayUrl, room.groupId)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const handleLeave = async () => {
    if (!room) return
    setBusy(true)
    try {
      await leaveGroup(room.relayUrl, room.groupId)
      closeRoom()
      setStatus(t(language, 'groupLeft'))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async () => {
    if (!room || !window.confirm(t(language, 'confirmDelete'))) return
    setBusy(true)
    try {
      await deleteGroup(room.relayUrl, room.groupId)
      closeRoom()
      setStatus(t(language, 'deleteGroup'))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const handleSaveMetadata = async () => {
    if (!room) return
    setBusy(true)
    try {
      await updateMetadata(room.relayUrl, room.groupId, {
        name: editName,
        about: editAbout,
      })
      setStatus(t(language, 'save'))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const handleInvite = async () => {
    if (!room) return
    setBusy(true)
    try {
      const code = await createInvite(room.relayUrl, room.groupId)
      const link = makeInviteLink(room.relayUrl, room.groupId, code)
      setInviteLink(link)
      try {
        await navigator.clipboard.writeText(link)
        setStatus(t(language, 'inviteCreated'))
      } catch {
        setStatus(link)
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const handleAddMember = async () => {
    if (!room || !memberPubkey.trim()) return
    setBusy(true)
    try {
      await inviteMember(room.relayUrl, room.groupId, memberPubkey.trim(), memberRole ? [memberRole] : [])
      setMemberPubkey('')
      setStatus(t(language, 'addAdmin'))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const handleRemoveMember = async (target: string) => {
    if (!room) return
    setBusy(true)
    try {
      await removeMember(room.relayUrl, room.groupId, target)
      setStatus(t(language, 'removeMember'))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  if (!pubkey) {
    return (
      <div className="min-h-[65vh] flex flex-col items-center justify-center gap-4 text-center px-6">
        <Users className="w-10 h-10 text-[var(--postilla-accent)]" />
        <h1 className="text-xl font-semibold">{t(language, 'groups')}</h1>
        <p className="max-w-sm text-sm text-[var(--postilla-secondary)]">{t(language, 'signInGroups')}</p>
        <button onClick={openAuthModal} className="rounded-xl px-4 py-2.5 bg-[var(--postilla-accent)] text-[#1B1916] text-sm font-semibold">
          {t(language, 'signIn')}
        </button>
      </div>
    )
  }

  if (room) {
    const title = room.metadata?.name || room.groupId
    const creatorProfile = profiles[room.metadata?.name || '']
    return (
      <div className="min-h-[70vh] flex flex-col">
        <header className="sticky top-0 z-10 bg-[var(--postilla-bg)]/95 backdrop-blur border-b border-[var(--postilla-border)] px-3 py-3">
          <div className="flex items-center gap-3">
            <button onClick={closeRoom} aria-label="Back to groups" className="p-2 rounded-lg hover:bg-[var(--postilla-surface)]">
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="h-9 w-9 rounded-lg bg-[var(--postilla-inset)] flex items-center justify-center">
              {room.metadata?.picture
                ? <img src={room.metadata.picture} alt="" className="w-9 h-9 object-cover rounded-lg" />
                : <Users className="w-4 h-4 text-[var(--postilla-accent)]" />}
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="font-semibold truncate">{title}</h1>
              <p className="text-[11px] text-[var(--postilla-secondary)] truncate">
                {room.members.length} {t(language, 'members').toLowerCase()} · {room.relayUrl.replace(/^wss?:\/\//, '')}
              </p>
            </div>
            <button onClick={() => void handleInvite()} disabled={busy || !isAdmin} title={t(language, 'invite')} className="p-2 rounded-lg border border-[var(--postilla-border)] disabled:opacity-40">
              <Copy className="w-4 h-4" />
            </button>
          </div>
          {room.metadata?.about && <p className="text-xs text-[var(--postilla-secondary)] mt-2 pl-12">{room.metadata.about}</p>}
          <div className="flex gap-2 mt-2 pl-12">
            {room.metadata?.isPrivate && <span className="text-[10px] border border-[var(--postilla-border)] rounded-full px-2 py-0.5">{t(language, 'privateGroup')}</span>}
            {room.metadata?.isClosed && <span className="text-[10px] border border-[var(--postilla-border)] rounded-full px-2 py-0.5">{t(language, 'closedGroup')}</span>}
            {room.metadata?.isRestricted && <span className="text-[10px] border border-[var(--postilla-border)] rounded-full px-2 py-0.5">{t(language, 'restrictedGroup')}</span>}
          </div>
        </header>

        <div className="flex-1 px-3 py-4 space-y-3 pb-36">
          {room.messages.length === 0 && (
            <div className="py-12 text-center text-sm text-[var(--postilla-secondary)]">{t(language, 'noMessages')}</div>
          )}
          {room.messages.map((message) => {
            const own = message.senderPubkey === pubkey.toLowerCase()
            const sender = profiles[message.senderPubkey]
            const replied = message.replyToId ? room.messages.find((item) => item.id === message.replyToId) : undefined
            return (
              <div key={message.id} className={`flex ${own ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[88%] sm:max-w-[75%] rounded-2xl border px-3 py-2.5 ${own ? 'bg-[var(--postilla-accent)]/10 border-[var(--postilla-accent)]/30' : 'bg-[var(--postilla-surface)] border-[var(--postilla-border)]'}`}>
                  <div className="text-[10px] text-[var(--postilla-secondary)] mb-1 flex items-center gap-2">
                    <span className="font-semibold">{own ? t(language, 'you') : sender?.display_name || sender?.name || message.senderPubkey.slice(0, 12)}</span>
                    <time>{new Date(message.createdAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                  </div>
                  {replied && (
                    <div className="border-l-2 border-[var(--postilla-accent)] pl-2 mb-2 text-[11px] text-[var(--postilla-secondary)] line-clamp-2">
                      {replied.content}
                    </div>
                  )}
                  <p className="text-sm whitespace-pre-wrap break-words">{message.content}</p>
                  <div className="flex justify-end mt-1">
                    <button onClick={() => setReplyTarget(message)} className="text-[10px] text-[var(--postilla-secondary)] hover:text-[var(--postilla-accent)]">
                      {t(language, 'reply')}
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>

        <div className="sticky bottom-14 md:bottom-0 z-10 bg-[var(--postilla-bg)] border-t border-[var(--postilla-border)] p-3 space-y-2">
          {room.metadata?.isRestricted && !canWrite && (
            <p className="text-xs text-amber-500">{t(language, 'restrictedGroup')}: your account is not listed as a member yet.</p>
          )}
          {replyTarget && (
            <div className="flex items-center justify-between rounded-lg bg-[var(--postilla-surface)] p-2 text-xs">
              <span className="truncate">{t(language, 'reply')}: {replyTarget.content}</span>
              <button onClick={() => setReplyTarget(null)} aria-label={t(language, 'cancel')}><X className="w-4 h-4" /></button>
            </div>
          )}
          <div className="flex items-end gap-2">
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              disabled={!canWrite || busy}
              rows={2}
              placeholder={canWrite ? t(language, 'writeMessage') : t(language, 'restrictedGroup')}
              className="min-h-11 max-h-32 flex-1 resize-y rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] px-3 py-2.5 text-sm focus:outline-none focus:border-[var(--postilla-accent)] disabled:opacity-50"
            />
            <button onClick={() => void submitMessage()} disabled={!canWrite || busy || !draft.trim()} className="h-11 w-11 shrink-0 rounded-xl bg-[var(--postilla-accent)] text-[#1B1916] flex items-center justify-center disabled:opacity-40">
              <Send className="w-4 h-4" />
            </button>
          </div>
          <div className="flex items-center justify-between text-[11px] text-[var(--postilla-secondary)]">
            <span>{room.loading ? t(language, 'loadingGroups') : room.members.length ? `${room.members.length} ${t(language, 'members').toLowerCase()}` : room.relayUrl}</span>
            <button onClick={() => void handleLeave()} disabled={busy} className="flex items-center gap-1 hover:text-[var(--postilla-accent)] disabled:opacity-40">
              <DoorOpen className="w-3.5 h-3.5" />{t(language, 'leave')}
            </button>
          </div>
          {isAdmin && (
            <details className="rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] p-3">
              <summary className="cursor-pointer text-xs font-semibold flex items-center gap-2"><Shield className="w-4 h-4" />{t(language, 'editGroup')} · {t(language, 'admins')}</summary>
              <div className="mt-3 space-y-2">
                <input value={editName} onChange={(event) => setEditName(event.target.value)} placeholder={t(language, 'groupName')} className="w-full rounded-lg bg-[var(--postilla-bg)] border border-[var(--postilla-border)] px-3 py-2 text-xs" />
                <textarea value={editAbout} onChange={(event) => setEditAbout(event.target.value)} placeholder={t(language, 'groupAbout')} rows={2} className="w-full rounded-lg bg-[var(--postilla-bg)] border border-[var(--postilla-border)] px-3 py-2 text-xs" />
                <button onClick={() => void handleSaveMetadata()} disabled={busy} className="rounded-lg bg-[var(--postilla-accent)] text-[#1B1916] px-3 py-2 text-xs font-semibold disabled:opacity-40">{t(language, 'save')}</button>
                <div className="border-t border-[var(--postilla-border)] pt-3 space-y-2">
                  <h3 className="text-xs font-semibold">{t(language, 'members')}</h3>
                  <div className="flex gap-2">
                    <input value={memberPubkey} onChange={(event) => setMemberPubkey(event.target.value)} placeholder="64-char public key" className="flex-1 min-w-0 rounded-lg bg-[var(--postilla-bg)] border border-[var(--postilla-border)] px-3 py-2 text-xs font-mono" />
                    <select value={memberRole} onChange={(event) => setMemberRole(event.target.value)} className="rounded-lg bg-[var(--postilla-bg)] border border-[var(--postilla-border)] px-2 text-xs">
                      <option value="admin">Admin</option>
                      <option value="moderator">Moderator</option>
                      <option value="">Member</option>
                    </select>
                    <button onClick={() => void handleAddMember()} disabled={busy || !memberPubkey.trim()} className="rounded-lg border border-[var(--postilla-border)] px-2 disabled:opacity-40"><UserPlus className="w-4 h-4" /></button>
                  </div>
                  <div className="space-y-1">
                    {room.members.map((member) => (
                      <div key={member} className="flex items-center gap-2 text-xs">
                        <span className="flex-1 min-w-0 truncate font-mono">{member}</span>
                        {member !== pubkey && <button onClick={() => void handleRemoveMember(member)} className="text-red-400">{t(language, 'removeMember')}</button>}
                      </div>
                    ))}
                  </div>
                </div>
                <button onClick={() => void handleDelete()} disabled={busy} className="w-full mt-2 rounded-lg border border-red-500/30 text-red-400 px-3 py-2 text-xs flex items-center justify-center gap-2 disabled:opacity-40">
                  <Trash2 className="w-3.5 h-3.5" />{t(language, 'deleteGroup')}
                </button>
              </div>
            </details>
          )}
          {inviteLink && <p className="text-[11px] break-all text-[var(--postilla-accent)]">{inviteLink}</p>}
        </div>
        {status && <div role="status" className="mx-3 mb-2 rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] px-3 py-2 text-xs">{status}</div>}
      </div>
    )
  }

  return (
    <div className="max-w-3xl mx-auto w-full px-3 sm:px-5 py-4 pb-24 space-y-4">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">{t(language, 'groups')}</h1>
          <p className="text-xs text-[var(--postilla-secondary)]">NIP-29 · Relay-based groups</p>
        </div>
        <button onClick={() => setShowCreate((value) => !value)} className="flex items-center gap-2 rounded-xl bg-[var(--postilla-accent)] text-[#1B1916] px-3 py-2 text-xs font-semibold">
          <Plus className="w-4 h-4" />{t(language, 'createGroup')}
        </button>
      </header>

      <div className="flex gap-2 border-b border-[var(--postilla-border)]">
        <button onClick={() => setTab('joined')} className={`px-3 py-2 text-sm border-b-2 ${tab === 'joined' ? 'border-[var(--postilla-accent)] text-[var(--postilla-accent)]' : 'border-transparent text-[var(--postilla-secondary)]'}`}>
          {t(language, 'joinedGroups')} ({joinedRooms.length})
        </button>
        <button onClick={() => { setTab('discover'); void discover() }} className={`px-3 py-2 text-sm border-b-2 ${tab === 'discover' ? 'border-[var(--postilla-accent)] text-[var(--postilla-accent)]' : 'border-transparent text-[var(--postilla-secondary)]'}`}>
          <Search className="w-3.5 h-3.5 inline mr-1" />{t(language, 'discoverGroups')}
        </button>
      </div>

      {showCreate && (
        <section className="rounded-2xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">{t(language, 'createGroup')}</h2>
            <button onClick={() => setShowCreate(false)} aria-label={t(language, 'cancel')}><X className="w-4 h-4" /></button>
          </div>
          <input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder={t(language, 'groupName')} className="w-full rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-bg)] px-3 py-2 text-sm" />
          <textarea value={newAbout} onChange={(event) => setNewAbout(event.target.value)} placeholder={t(language, 'groupAbout')} rows={2} className="w-full rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-bg)] px-3 py-2 text-sm" />
          <input value={newRelay} onChange={(event) => setNewRelay(event.target.value)} placeholder={t(language, 'groupRelay')} className="w-full rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-bg)] px-3 py-2 text-xs font-mono" />
          <div className="grid grid-cols-2 gap-2 text-xs">
            <label className="flex items-center gap-2"><input type="checkbox" checked={newPrivate} onChange={(event) => setNewPrivate(event.target.checked)} />{t(language, 'privateGroup')}</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={newClosed} onChange={(event) => setNewClosed(event.target.checked)} />{t(language, 'closedGroup')}</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={newRestricted} onChange={(event) => setNewRestricted(event.target.checked)} />{t(language, 'restrictedGroup')}</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={newHidden} onChange={(event) => setNewHidden(event.target.checked)} />{t(language, 'hiddenGroup')}</label>
          </div>
          <button onClick={() => void submitCreateGroup()} disabled={busy || !newName.trim()} className="rounded-xl bg-[var(--postilla-accent)] text-[#1B1916] px-4 py-2.5 text-sm font-semibold disabled:opacity-40">
            {t(language, 'createGroup')}
          </button>
        </section>
      )}

      <section className="rounded-2xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="font-semibold text-sm">{t(language, 'addGroup')}</h2>
            <p className="text-[11px] text-[var(--postilla-secondary)] mt-0.5">{t(language, 'groupIdentifier')}</p>
          </div>
          <button onClick={() => setShowJoin((value) => !value)} className="rounded-lg border border-[var(--postilla-border)] p-2"><Plus className="w-4 h-4" /></button>
        </div>
        {showJoin && (
          <div className="mt-3 space-y-2">
            <input value={identifier} onChange={(event) => setIdentifier(event.target.value)} placeholder="wss://groups.example'group-id?code=…" className="w-full rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-bg)] px-3 py-2.5 text-xs font-mono" />
            <button onClick={() => void submitAddGroup()} disabled={busy || !identifier.trim()} className="rounded-lg bg-[var(--postilla-accent)] text-[#1B1916] px-3 py-2 text-xs font-semibold disabled:opacity-40">{t(language, 'join')}</button>
          </div>
        )}
      </section>

      {loadingGroups && <p className="text-xs text-[var(--postilla-secondary)]">{t(language, 'loadingGroups')}</p>}
      {storeError && <p role="alert" className="text-xs text-amber-500">{storeError}</p>}
      {status && <p role="status" className="text-xs text-[var(--postilla-accent)]">{status}</p>}

      {tab === 'joined' && (
        <div className="space-y-2">
          {joinedRooms.length === 0 && !loadingGroups && <p className="py-10 text-center text-sm text-[var(--postilla-secondary)]">{t(language, 'noGroups')}</p>}
          {joinedRooms.map((item) => (
            <GroupCard key={groupKey(item.relayUrl, item.groupId)} room={item} language={language} onOpen={() => openRoom(item.relayUrl, item.groupId)} />
          ))}
        </div>
      )}

      {tab === 'discover' && (
        <div className="space-y-2">
          {discoveryLoading && <p className="text-xs text-[var(--postilla-secondary)]">{t(language, 'loadingGroups')}</p>}
          {!discoveryLoading && discoveredGroups.length === 0 && <p className="py-10 text-center text-sm text-[var(--postilla-secondary)]">{t(language, 'discoverEmpty')}</p>}
          {discoveredGroups.map((item) => (
            <div key={groupKey(item.relayUrl, item.metadata.groupId)} className="rounded-2xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] p-4">
              <div className="flex gap-3">
                <div className="h-10 w-10 rounded-xl bg-[var(--postilla-inset)] flex items-center justify-center"><Users className="w-5 h-5 text-[var(--postilla-accent)]" /></div>
                <div className="flex-1 min-w-0">
                  <h3 className="font-semibold truncate">{item.metadata.name || item.metadata.groupId}</h3>
                  <p className="text-xs text-[var(--postilla-secondary)] mt-1">{item.metadata.about || t(language, 'noDescription')}</p>
                  <p className="text-[10px] text-[var(--postilla-secondary)] mt-2">{item.members.length} {t(language, 'members').toLowerCase()} · {item.relayUrl}</p>
                  <button onClick={() => void joinGroup(item.relayUrl, item.metadata.groupId).then(() => openRoom(item.relayUrl, item.metadata.groupId)).catch((error) => setStatus(error instanceof Error ? error.message : String(error)))} disabled={busy} className="mt-3 rounded-lg bg-[var(--postilla-accent)] text-[#1B1916] px-3 py-2 text-xs font-semibold disabled:opacity-40">{t(language, 'join')}</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
