-- Le scadenze fiscali intestate a chi non ha una societa'.
--
-- L'auto-sync di vat.html e corp-tax.html creava una riga per ogni cliente
-- attivo, persone fisiche comprese. Dal 20261208 non lo fa piu', ma le righe
-- gia' create restavano: 34 VAT e 32 Corporate Tax.
--
-- Si cancellano solo quelle COMPLETAMENTE vuote: nessuna data, nessuna nota.
-- Erano tutte cosi', ma la condizione resta scritta perche' una riga con
-- dentro qualcosa e' un dato, non spazzatura, e nessuno deve poter rigiocare
-- questa migrazione perdendo una scadenza vera.
delete from public.vat_register v
 using public.clients c
 where c.id = v.client_id
   and c.client_kind = 'individual'
   and v.application_date is null and v.approval_date is null
   and v.return_deadline_1 is null and v.return_deadline_2 is null
   and v.return_deadline_3 is null and v.return_deadline_4 is null
   and v.payment_to_studio is null and v.payment_vat is null and v.notes is null;

delete from public.corporate_tax t
 using public.clients c
 where c.id = t.client_id
   and c.client_kind = 'individual'
   and t.deadline is null and t.application_submitted is null
   and t.approval_date is null and t.month_group is null and t.notes is null;
