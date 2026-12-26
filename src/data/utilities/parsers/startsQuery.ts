/**
 * Matches text that starts with a command word, for the "Missing ; before" error when a query runs on into the next.
 */
export const startsQueryMatch: RegExp = /^\s*(alter|begin|commit|create|delete|describe|drop|infer|insert|read|rollback|select|show|start|update|use)(?![a-z0-9_-])/i
