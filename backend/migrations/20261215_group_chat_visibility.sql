-- Project group chat: a message addressed to everyone (receiver_role 'All', no receiver_id) must be readable by
-- every member of that project. Before this, the read policy only allowed the sender, the receiver and admins,
-- so a group message (receiver_id NULL) was visible only to whoever sent it (plus admins).
--
-- Read access to client_messages after this migration:
--   * admins: everything,
--   * the sender and the named receiver of a message,
--   * group messages ('All'): every member of the project (client, PM, site manager, assigned worker, supplier),
--   * a message sent to a role channel with no named person (e.g. the client wrote to "Site Manager" before one
--     was assigned): members of the project who hold that role.
-- Private chats between the client and one role stay private to those two.
BEGIN;

-- Project membership for chat: the shared rule, plus workers assigned by profile id and suppliers with an order.
CREATE OR REPLACE FUNCTION public.cf_message_project_member(p_user_id uuid, p_project_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT p_user_id IS NOT NULL AND p_project_id IS NOT NULL AND (
    public.cf_user_project_access(p_user_id, p_project_id)
    OR EXISTS (SELECT 1 FROM public.site_workers sw WHERE sw.project_id = p_project_id AND sw.worker_id = p_user_id)
    OR EXISTS (SELECT 1 FROM public.purchase_orders po WHERE po.project_id = p_project_id AND po.supplier_id = p_user_id)
  )
$$;
REVOKE ALL ON FUNCTION public.cf_message_project_member(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cf_message_project_member(uuid, uuid) TO authenticated;

-- Replace every existing read policy on client_messages with the one rule above.
DO $$
DECLARE pol record;
BEGIN
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'client_messages' AND cmd = 'SELECT' LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.client_messages', pol.policyname);
  END LOOP;
END $$;

CREATE POLICY cf_client_messages_select ON public.client_messages FOR SELECT TO authenticated
USING (
  public.cf_is_admin()
  OR sender_id = auth.uid()
  OR receiver_id = auth.uid()
  OR (receiver_id IS NULL
      AND public.cf_current_role() IS NOT NULL  -- approved and not deactivated
      AND coalesce(receiver_role, 'All') IN ('All', public.cf_current_role())
      AND public.cf_message_project_member(auth.uid(), project_id))
);

COMMIT;

SELECT 'group_chat_visibility_ok' AS result,
       count(*) FILTER (WHERE receiver_role = 'All' OR receiver_id IS NULL) AS group_messages
FROM public.client_messages;
