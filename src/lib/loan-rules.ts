// Shared rules for employee loan requests — used by both the self-service form
// (src/components/hr/MyLoansPage.tsx, /api/hr/loans/mine) and the HR/Finance screen
// (src/components/hr/EmployeeLoansPage.tsx, /api/hr/loans and /api/hr/loans/[id]).
// Amount, tenor and reason are all required; tenor is 1–48 months.
export const MAX_LOAN_TERM_MONTHS = 48

export const LOAN_TERM_OPTIONS = Array.from({ length: MAX_LOAN_TERM_MONTHS }, (_, i) => i + 1)

export const LOAN_TERM_ERROR = `Tenor must be between 1 and ${MAX_LOAN_TERM_MONTHS} months`

export function isValidLoanTerm(term: number): boolean {
  return Number.isInteger(term) && term >= 1 && term <= MAX_LOAN_TERM_MONTHS
}
