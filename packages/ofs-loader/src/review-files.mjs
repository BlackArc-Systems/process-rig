// Patterns for workspace files. x-blackarc.reviewFiles lists the files that a gate stage puts in its review.
const maxPatterns = 20

export const validFilePattern = (pattern) => typeof pattern === 'string' && pattern.length <= 512 && !/[\\\x00-\x1f\x7f]|\*\*/.test(pattern) &&
  pattern.split('/').every((part) => part && part !== '.' && part !== '..' && !/^\.git$/i.test(part))

export function readReviewFiles(value, location, hasGates) {
  if (value === undefined) return undefined
  if (!hasGates) throw new Error(location + ': x-blackarc.reviewFiles requires a gate on the same stage')
  if (!Array.isArray(value) || !value.length || value.length > maxPatterns || new Set(value).size !== value.length || !value.every(validFilePattern)) {
    throw new Error(location + ': x-blackarc.reviewFiles must list 1 to ' + maxPatterns +
      ' different relative file paths. * matches inside one folder or file name; .., .git, ** and backslashes are not allowed')
  }
  return value
}

/** True when the path matches the pattern. A * never crosses a slash. */
export function matchesFilePattern(pattern, path) {
  return new RegExp('^' + pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]]/g, '\\$&')).join('[^/]*') + '$').test(path)
}
