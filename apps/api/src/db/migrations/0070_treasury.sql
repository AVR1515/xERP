-- Treasury: projected cash flow, loans with amortization, investments, FX forwards (T13.3).
CREATE TABLE tr_loans (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL, lender text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'closed')),
  principal numeric(18,2) NOT NULL CHECK (principal > 0), annual_rate numeric(7,4) NOT NULL CHECK (annual_rate >= 0 AND annual_rate <= 100), term_months integer NOT NULL CHECK (term_months BETWEEN 1 AND 600),
  amortization text NOT NULL DEFAULT 'annuity' CHECK (amortization IN ('annuity', 'equal_principal', 'interest_only')), start_date date NOT NULL,
  loan_account_id uuid NOT NULL REFERENCES gl_accounts(id), interest_account_id uuid NOT NULL REFERENCES gl_accounts(id), bank_account_id uuid NOT NULL REFERENCES bank_accounts(id),
  disbursement_journal_id uuid, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1, UNIQUE (company_id, number)
);
CREATE TABLE tr_loan_payments (
  loan_id uuid NOT NULL REFERENCES tr_loans(id), no integer NOT NULL, due_date date NOT NULL, principal numeric(18,2) NOT NULL, interest numeric(18,2) NOT NULL, payment numeric(18,2) NOT NULL, balance numeric(18,2) NOT NULL,
  paid_on date, journal_id uuid, PRIMARY KEY (loan_id, no)
);
CREATE TABLE tr_investments (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL, name text NOT NULL, kind text NOT NULL CHECK (kind IN ('cd', 'treasury_bill', 'money_market', 'bond')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'matured')), principal numeric(18,2) NOT NULL CHECK (principal > 0), annual_rate numeric(7,4) NOT NULL CHECK (annual_rate >= 0),
  start_date date NOT NULL, maturity_date date NOT NULL, investment_account_id uuid NOT NULL REFERENCES gl_accounts(id), income_account_id uuid NOT NULL REFERENCES gl_accounts(id), bank_account_id uuid NOT NULL REFERENCES bank_accounts(id),
  purchase_journal_id uuid, maturity_journal_id uuid, interest_received numeric(18,2), created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1, UNIQUE (company_id, number), CHECK (maturity_date > start_date)
);
CREATE TABLE tr_hedges (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL, currency char(3) NOT NULL REFERENCES loc_currencies(code), direction text NOT NULL CHECK (direction IN ('buy', 'sell')),
  notional numeric(18,2) NOT NULL CHECK (notional > 0), contract_rate numeric(20,10) NOT NULL CHECK (contract_rate > 0), trade_date date NOT NULL, settlement_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'cancelled')), settle_rate numeric(20,10), realized numeric(18,2), settled_on date, journal_id uuid, counterparty text,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1, UNIQUE (company_id, number), CHECK (settlement_date >= trade_date)
);
CREATE TABLE tr_cash_items (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), item_date date NOT NULL, description text NOT NULL, amount numeric(18,2) NOT NULL CHECK (amount <> 0),
  category text NOT NULL DEFAULT 'other', created_by uuid, created_at timestamptz NOT NULL DEFAULT now()
);

-- down
DROP TABLE tr_cash_items; DROP TABLE tr_hedges; DROP TABLE tr_investments; DROP TABLE tr_loan_payments; DROP TABLE tr_loans;
