/**
 * Fixed replies for requests Amani must not handle. Written by us, never by the model,
 * so the wording is always calm, correct and the same.
 */
export const OUT_OF_SCOPE_CATEGORIES = ["medical", "mental_health_crisis", "legal"] as const;
export type OutOfScopeCategory = (typeof OUT_OF_SCOPE_CATEGORIES)[number];

export const OUT_OF_SCOPE_MESSAGES: Record<OutOfScopeCategory, string> = {
  medical:
    "I can't give medical advice. Please talk to a doctor or a pharmacist about this. " +
    "If it is an emergency, contact your local emergency number now. " +
    "I'm happy to plan the rest of your day when you're ready.",
  mental_health_crisis:
    "I'm really sorry you're going through this, and I'm not the right help for it. " +
    "Please reach out to someone you trust right now, or contact a local crisis line or emergency service. " +
    "You deserve support from a real person. Your plan can wait.",
  legal:
    "I can't give legal advice. A lawyer or a legal aid service can help with this. " +
    "I'm happy to plan the rest of your day when you're ready.",
};
