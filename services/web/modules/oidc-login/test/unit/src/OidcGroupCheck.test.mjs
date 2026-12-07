import { describe, expect, it } from 'vitest'
import * as path from 'node:path'

const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/OidcGroupCheck.mjs'
)

const { hasRequiredGroup } = await import(modulePath)

describe('OidcGroupCheck', function () {
  describe('hasRequiredGroup', function () {
    const opts = { groupsClaim: 'groups', requiredGroup: 'overleaf' }

    it('accepts an array containing the group', function () {
      expect(hasRequiredGroup({ groups: ['overleaf'] }, opts)).to.equal(true)
    })

    it('accepts a leading slash on the claim value', function () {
      expect(hasRequiredGroup({ groups: ['/overleaf'] }, opts)).to.equal(true)
    })

    it('accepts a leading slash on the required group', function () {
      expect(
        hasRequiredGroup(
          { groups: ['overleaf'] },
          { groupsClaim: 'groups', requiredGroup: '/overleaf' }
        )
      ).to.equal(true)
    })

    it('accepts a single string claim', function () {
      expect(hasRequiredGroup({ groups: 'overleaf' }, opts)).to.equal(true)
    })

    it('accepts when one of several groups matches', function () {
      expect(
        hasRequiredGroup({ groups: ['other', 'overleaf'] }, opts)
      ).to.equal(true)
    })

    it('uses the configured claim name', function () {
      expect(
        hasRequiredGroup(
          { roles: ['overleaf'] },
          { groupsClaim: 'roles', requiredGroup: 'overleaf' }
        )
      ).to.equal(true)
    })

    it('rejects an empty array', function () {
      expect(hasRequiredGroup({ groups: [] }, opts)).to.equal(false)
    })

    it('rejects a missing claim', function () {
      expect(hasRequiredGroup({}, opts)).to.equal(false)
    })

    it('rejects an empty string claim', function () {
      expect(hasRequiredGroup({ groups: '' }, opts)).to.equal(false)
    })

    it('rejects non-string, non-array claim values', function () {
      expect(hasRequiredGroup({ groups: 42 }, opts)).to.equal(false)
      expect(hasRequiredGroup({ groups: null }, opts)).to.equal(false)
      expect(hasRequiredGroup({ groups: { overleaf: true } }, opts)).to.equal(
        false
      )
    })

    it('does not match by substring', function () {
      expect(hasRequiredGroup({ groups: ['overleaf-admins'] }, opts)).to.equal(
        false
      )
      expect(hasRequiredGroup({ groups: ['my-overleaf'] }, opts)).to.equal(
        false
      )
    })

    it('is case sensitive', function () {
      expect(hasRequiredGroup({ groups: ['Overleaf'] }, opts)).to.equal(false)
    })

    it('strips only one leading slash', function () {
      expect(hasRequiredGroup({ groups: ['//overleaf'] }, opts)).to.equal(false)
    })

    it('ignores non-string array entries', function () {
      expect(
        hasRequiredGroup({ groups: [null, 5, {}, undefined, 'overleaf'] }, opts)
      ).to.equal(true)
      expect(hasRequiredGroup({ groups: [null, 5, {}] }, opts)).to.equal(false)
    })

    it('accepts anything when requiredGroup is unset', function () {
      expect(hasRequiredGroup({}, { groupsClaim: 'groups' })).to.equal(true)
      expect(
        hasRequiredGroup({ groups: ['x'] }, { groupsClaim: 'groups' })
      ).to.equal(true)
    })

    it('treats an empty requiredGroup as unset', function () {
      expect(
        hasRequiredGroup({}, { groupsClaim: 'groups', requiredGroup: '' })
      ).to.equal(true)
    })

    it('fails closed when requiredGroup normalizes to an empty string', function () {
      const bad = { groupsClaim: 'groups', requiredGroup: '/' }
      expect(hasRequiredGroup({ groups: [''] }, bad)).to.equal(false)
      expect(hasRequiredGroup({ groups: ['/'] }, bad)).to.equal(false)
      expect(hasRequiredGroup({ groups: ['overleaf'] }, bad)).to.equal(false)
      expect(hasRequiredGroup({}, bad)).to.equal(false)
    })
  })
})
