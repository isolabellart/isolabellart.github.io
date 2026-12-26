import { describe, expect, it } from 'vitest'
import app from './App.tsx?raw'
import layout from './components/Layout.tsx?raw'

describe('retired public group entry points', () => {
  it('redirects old routes without loading or modifying saved rooms', () => {
    expect(app).toContain('<Route path="/groups" element={<Navigate to="/" replace />} />')
    expect(app + layout).not.toMatch(/useGroupStore|loadJoinedGroups|GroupsPage|groupMessageCache/)
    expect(layout).not.toContain('/groups')
  })
})
