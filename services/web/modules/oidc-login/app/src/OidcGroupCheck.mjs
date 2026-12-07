/**
 * Strip a single leading slash (Keycloak-style group paths).
 *
 * @param {string} group
 * @returns {string}
 */
function normalizeGroup(group) {
  return group.startsWith('/') ? group.slice(1) : group
}

/**
 * Check whether the OIDC claims satisfy the required group. Matching is exact
 * and case sensitive after stripping one leading slash; never a substring
 * match. Always true when no group is required. A configured group that
 * normalizes to the empty string (for example '/') fails closed.
 *
 * @param {Record<string, unknown>} claims
 * @param {{ groupsClaim: string, requiredGroup?: string }} options
 * @returns {boolean}
 */
function hasRequiredGroup(claims, { groupsClaim, requiredGroup }) {
  if (!requiredGroup) {
    return true
  }
  const value = claims?.[groupsClaim]
  const groups = Array.isArray(value) ? value : [value]
  const required = normalizeGroup(requiredGroup)
  if (!required) {
    return false
  }
  return groups.some(
    group => typeof group === 'string' && normalizeGroup(group) === required
  )
}

export { hasRequiredGroup }

export default { hasRequiredGroup }
