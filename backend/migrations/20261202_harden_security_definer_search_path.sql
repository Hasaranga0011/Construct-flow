-- Harden SECURITY DEFINER functions against search_path hijacking.
-- Applies SET search_path = public, pg_temp safely if each function exists.

DO $$
DECLARE
    fn RECORD;
BEGIN
    FOR fn IN
        SELECT n.nspname AS schema_name,
               p.proname AS func_name,
               pg_get_function_identity_arguments(p.oid) AS args
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.prosecdef = true
          AND p.proname IN (
              'handle_new_supplier',
              'admin_approve_supplier',
              'admin_set_user_role',
              'update_material_stock_on_po_delivery'
          )
    LOOP
        EXECUTE format(
            'ALTER FUNCTION %I.%I(%s) SET search_path = public, pg_temp;',
            fn.schema_name,
            fn.func_name,
            fn.args
        );
    END LOOP;
END $$;
