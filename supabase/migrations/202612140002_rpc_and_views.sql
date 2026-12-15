-- Transactional RPC functions & reporting helpers for UAE AI Accounts Department Agent

CREATE OR REPLACE FUNCTION public.create_invoice_with_items(
  p_invoice JSONB,
  p_items JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_invoice_id UUID;
  v_item JSONB;
  v_idx INTEGER := 1;
BEGIN
  INSERT INTO public.invoices (
    company_id, customer_id, invoice_number, issue_date, due_date,
    supplier_name, supplier_trn, supplier_address,
    customer_name, customer_trn, customer_address,
    subtotal_aed, discount_total_aed, taxable_amount_aed, vat_total_aed, grand_total_aed,
    currency, rule_version, status, notes, history
  )
  VALUES (
    (p_invoice->>'company_id')::UUID,
    NULLIF(p_invoice->>'customer_id', '')::UUID,
    p_invoice->>'invoice_number',
    (p_invoice->>'issue_date')::DATE,
    (p_invoice->>'due_date')::DATE,
    p_invoice->>'supplier_name',
    p_invoice->>'supplier_trn',
    p_invoice->>'supplier_address',
    p_invoice->>'customer_name',
    p_invoice->>'customer_trn',
    p_invoice->>'customer_address',
    (p_invoice->>'subtotal_aed')::NUMERIC,
    (p_invoice->>'discount_total_aed')::NUMERIC,
    (p_invoice->>'taxable_amount_aed')::NUMERIC,
    (p_invoice->>'vat_total_aed')::NUMERIC,
    (p_invoice->>'grand_total_aed')::NUMERIC,
    COALESCE(p_invoice->>'currency', 'AED'),
    p_invoice->>'rule_version',
    COALESCE(p_invoice->>'status', 'draft'),
    p_invoice->>'notes',
    COALESCE(p_invoice->'history', '[]'::jsonb)
  )
  RETURNING id INTO v_invoice_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    INSERT INTO public.invoice_items (
      invoice_id, line_order, description, quantity, unit_price_aed,
      discount_aed, vat_rate, taxable_amount_aed, vat_amount_aed, line_total_aed
    )
    VALUES (
      v_invoice_id,
      v_idx,
      v_item->>'description',
      (v_item->>'quantity')::NUMERIC,
      (v_item->>'unit_price_aed')::NUMERIC,
      COALESCE((v_item->>'discount_aed')::NUMERIC, 0),
      COALESCE((v_item->>'vat_rate')::NUMERIC, 5),
      (v_item->>'taxable_amount_aed')::NUMERIC,
      (v_item->>'vat_amount_aed')::NUMERIC,
      (v_item->>'line_total_aed')::NUMERIC
    );
    v_idx := v_idx + 1;
  END LOOP;

  RETURN jsonb_build_object('invoice_id', v_invoice_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_monthly_financial_summary()
RETURNS TABLE (
  month TEXT,
  type VARCHAR,
  total_aed NUMERIC,
  vat_aed NUMERIC
)
LANGUAGE sql
STABLE
AS $$
  SELECT
    TO_CHAR(transaction_date, 'YYYY-MM') AS month,
    type,
    COALESCE(SUM(amount_aed), 0)::NUMERIC(14,2) AS total_aed,
    COALESCE(SUM(vat_amount_aed), 0)::NUMERIC(14,2) AS vat_aed
  FROM public.financial_records
  WHERE deleted_at IS NULL
  GROUP BY TO_CHAR(transaction_date, 'YYYY-MM'), type
  ORDER BY month ASC;
$$;
