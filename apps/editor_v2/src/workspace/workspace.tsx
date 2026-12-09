import { Files, List } from "@phosphor-icons/react";
import {
  lazyRouteComponent,
  Link,
  useMatch,
  useNavigate,
  useParams,
  useRouterState,
  useSearch,
} from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ApiFailure, type EditorApi } from "../api/client";
import {
  permissionsQuery,
  serviceQuery,
  servicesQuery,
  estateVersionQuery,
  pageQuery,
} from "../api/queries";
import {
  CreateRemotePageDialog,
  CreateRemoteServiceDialog,
  DeleteRemotePageDialog,
} from "./remote-page-dialogs";
import { AppNav } from "./app-nav";
import { CollectionScreen, CollectionsScreen } from "./collections";
import { CategoriesScreen } from "./categories-screen";
import { HistoryScreen } from "./history-screen";
import { loadPageEditor, loadReviews } from "./preload";
import { listedServiceRows, remoteServiceRows } from "./service-pages";
import { ServiceNav } from "./service-nav";
import { workspaceLink } from "./navigation";
import { Banner } from "../ui/banner";
import { Bar, type Crumb } from "../ui/bar";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { LoadingState } from "../ui/loading-state";
import { TextLink } from "../ui/text-link";
import { Sidebar, useSidebar } from "../ui/sidebar";
import { useLatched } from "../ui/use-latched";
import { useScreenPlace } from "./screen-place";
import { ScreenTitle } from "./screen-title";
import { DocumentSessions, keptViews } from "./document-views";
import { GovbbLogo } from "./govbb-logo";
import { ServicesList } from "./services-list";
import { SitePagesScreen } from "./site-pages-screen";
import type { ServicesSearch } from "./services-search";
import type { PageDocument, WorkspaceLocation } from "./model";
import { pageHasUnsavedChanges, type PageSession } from "./page-session";
import { usePageLeaveGuard } from "./page-leave-guard";
import { forgetUnsavedWork } from "./unsaved-work";
import { YourAccess } from "./your-access";
import { PeopleScreen } from "./people-screen";

type Account = {
  email: string;
  /** Whether the API lets someone decide on their own change: only for one local developer under the auth bypass. */
  selfApproval?: boolean;
  onSignOut: () => Promise<string | undefined>;
  notice?: string;
};

const SIDEBAR_KEY = "govbb-editor:sidebar-collapsed";

// The router's lazy rather than React's: if a release has replaced these files since the editor loaded, it reloads the
// page once instead of failing the whole workspace
const RemotePagePane = lazyRouteComponent(loadPageEditor, "RemotePagePane");

const ReviewQueueScreen = lazyRouteComponent(loadReviews, "ReviewQueueScreen");

const ReviewScreen = lazyRouteComponent(loadReviews, "ReviewScreen");

/** What someone without the editor role is told, on every screen. */
const READ_ONLY =
  "You can read pages, categories and collections but not change them, because you don’t have the editor role. Ask an admin to give it to you.";

/** Why something that needs a permission is off, where they couldn't be read; the app's banner offers Try again. */
const UNCHECKED = "We couldn’t check your permissions.";

/** Authenticated API services and page editors; no browser-local workspace is loaded. */
export function ServiceWorkspace({
  api,
  email,
  selfApproval,
  onSignOut,
  notice,
}: Account & { api: EditorApi }) {
  const params = useParams({ strict: false });
  const href = useRouterState({ select: (state) => state.location.href });
  const routerNavigate = useNavigate();
  const listSearch = useSearch({ from: "/_workspace/services", shouldThrow: false });
  const onSitePages = !!useMatch({ from: "/_workspace/site-pages", shouldThrow: false });
  const sitePageId = onSitePages ? params.pageId : undefined;
  const onCategories = !!useMatch({ from: "/_workspace/categories", shouldThrow: false });
  const onReviews = !!useMatch({ from: "/_workspace/reviews", shouldThrow: false });
  const reviewing = params.pageId;
  const historySearch = useSearch({ from: "/_workspace/history/$pageId", shouldThrow: false });
  const onHistory = !!historySearch;
  const onCollections = !!useMatch({ from: "/_workspace/collections", shouldThrow: false });
  const peopleSearch = useSearch({ from: "/_workspace/people", shouldThrow: false });
  const onPeople = !!peopleSearch;

  const collectionSearch = useSearch({
    from: "/_workspace/collections/$key",
    shouldThrow: false,
  });

  const collectionKey = onCollections ? params.key : undefined;
  const [servicesSearch, setServicesSearch] = useState<ServicesSearch>({});

  const location = params.serviceId
    ? { serviceId: params.serviceId, documentId: params.documentId }
    : undefined;

  const documentId = sitePageId ?? location?.documentId;
  const [panes, setPanes] = useState<string[]>(() => (documentId ? [documentId] : []));
  const [sessions] = useState(() => new DocumentSessions());

  const [pageSessions, setPageSessions] = useState<ReadonlyMap<string, PageSession>>(
    () => new Map(),
  );

  const pageSessionsRef = useRef(pageSessions);
  const getPages = useCallback(() => pageSessionsRef.current, []);

  const trackPageSession = useCallback((id: string, session: PageSession | undefined) => {
    if (pageSessionsRef.current.get(id) === session) return;
    const next = new Map(pageSessionsRef.current);

    if (session) next.set(id, session);
    else next.delete(id);
    pageSessionsRef.current = next;
    setPageSessions(next);
  }, []);

  const discardPages = useCallback(
    (ids: readonly string[]) => {
      const next = new Map(pageSessionsRef.current);

      for (const id of ids) {
        next.delete(id);
        sessions.forget(id);
        forgetUnsavedWork(id);
      }

      pageSessionsRef.current = next;
      setPageSessions(next);
      setPanes((previous) => previous.filter((id) => !ids.includes(id)));
    },
    [sessions],
  );

  const stores = useMemo(
    () => new Map([...pageSessions].map(([id, session]) => [id, session.store])),
    [pageSessions],
  );

  useEffect(() => {
    if (!documentId) return;

    const kept = keptViews(panes, documentId, (id) => {
      const page = pageSessions.get(id);

      return !page || (!pageHasUnsavedChanges(page) && !page.isSaving());
    });

    if (kept.length === panes.length && kept.every((id, index) => panes[index] === id)) return;

    for (const id of panes.filter((id) => !kept.includes(id))) {
      const page = pageSessions.get(id);

      if (page) sessions.close(id, page.getBaseline().page.version);
    }

    setPanes(kept);
  }, [documentId, panes, pageSessions, sessions]);
  useEffect(() => {
    setDialog(null);
  }, [documentId]);

  const [dialog, setDialog] = useState<"service" | "page" | "delete" | null>(null);
  const shown = useLatched(dialog);
  // Remount on each opening to clear the previous form and request state.
  const [opened, setOpened] = useState(0);

  const [deleteSnapshot, setDeleteSnapshot] = useState<(PageDocument & { version: number }) | null>(
    null,
  );

  const openDialog = (kind: "service" | "page" | "delete") => {
    if (kind === "delete") {
      const session = deletable && pageSessionsRef.current.get(deletable.id);

      if (!deletable || !session || session.isSaving()) return;
      const page = session.getBaseline().page;
      setDeleteSnapshot({ ...deletable, title: page.title, version: page.version });
    }

    setOpened((count) => count + 1);
    setDialog(kind);
  };

  const [error, setError] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const content = useRef<HTMLElement>(null);
  const sidebar = useSidebar(SIDEBAR_KEY);
  // Always beside the page on a wide screen, so nothing about it is remembered
  const appNav = useSidebar();
  const client = useQueryClient();
  useQuery({ ...estateVersionQuery(api, client), notifyOnChangeProps: [] });

  const remote = useQuery({
    ...serviceQuery(api, location?.serviceId ?? ""),
    enabled: !!location,
  });

  const listed = useQuery({ ...servicesQuery(api), enabled: false }).data?.find(
    (item) => item.id === location?.serviceId,
  );

  const sitePageRead = useQuery({ ...pageQuery(api, sitePageId ?? ""), enabled: false });
  const sitePage = sitePageRead.data;
  const permissionsRead = useQuery(permissionsQuery(api));
  const permissions = permissionsRead.data;
  // They couldn't be read: what needs them says so, rather than that it needs a role this person may well have
  const unchecked = !permissions && permissionsRead.errorUpdateCount > 0;
  // Until the permissions load, deleting a public page, changing categories and adding a collection wait rather than
  // offering what the API may refuse
  const publisher = permissions?.includes("pages:publish") ?? false;
  const categorizer = permissions?.includes("categories:manage") ?? false;
  // Adding a collection sets the fields every record holds, so not every editor may (#3681)
  const collector = permissions?.includes("collections:manage") ?? false;
  // Without them pages and records still read, but can't be changed. Until the permissions load everyone is offered
  // the changes, since nearly everyone edits; the API refuses anyone who doesn't
  const readOnly = !!permissions && !permissions.includes("pages:edit");
  const recordsReadOnly = !!permissions && !permissions.includes("collections:edit");

  const rows = useMemo(() => (remote.data ? remoteServiceRows(remote.data) : []), [remote.data]);
  const selected = rows.find((row) => row.document.id === documentId)?.document;
  const activePageId = sitePageId ?? selected?.id;

  // What Delete page removes: the service's selected page, or the open site page. A site page is given the role
  // "supporting" because DeleteRemotePageDialog reads `role`: "entry" would ask to delete a service, and "supporting"
  // names the page by its title
  const deletable: PageDocument | undefined = sitePageId
    ? sitePage && { id: sitePage.id, title: sitePage.title, kind: "page", role: "supporting" }
    : selected;

  const sitePageReason = useId();

  // Why a page can't be deleted for its visibility: a public one needs an approver, in the sidebar and on a site page
  const publicDeleteBlocked = (visibility: string | undefined) =>
    !publisher && visibility === "public"
      ? unchecked
        ? UNCHECKED
        : "Only approvers can delete a public page."
      : undefined;

  const sitePageBlocked = readOnly
    ? "You need the editor role to delete pages."
    : publicDeleteBlocked(sitePage?.visibility);

  // The page being deleted, kept while its dialog fades away after the page itself has gone
  const deleting = useLatched(dialog === "delete" ? deleteSnapshot : null);

  const missing =
    (!!location &&
      ((remote.error instanceof ApiFailure && remote.error.status === 404) ||
        (!!remote.data && !!documentId && !selected))) ||
    (sitePageRead.error instanceof ApiFailure && sitePageRead.error.status === 404);

  const place = useScreenPlace(
    remote.data,
    selected,
    documentId ? stores.get(documentId) : undefined,
  );

  const serviceName = place.service ?? listed?.title;
  const servicePages = !!location && !missing && (!!remote.data || remote.isPending);

  // When the sidebar is hidden, move its toggle into the page bar so it stays reachable.
  const showPages =
    servicePages && !(sidebar.wide && sidebar.open) ? (
      <Sidebar.Toggle sidebar={sidebar} label="Pages" />
    ) : null;

  const serviceStatus = remote.error instanceof ApiFailure ? remote.error.status : undefined;

  const serviceRecovery =
    serviceStatus === 401 ? (
      <Button
        variant="secondary"
        onClick={() =>
          void routerNavigate({
            to: "/auth",
            search: { state: "sign-in", returnTo: href, reason: "provider" },
          })
        }
      >
        Sign in again
      </Button>
    ) : (
      <Button
        variant="secondary"
        pending={remote.isFetching}
        pendingLabel="Refreshing service…"
        onClick={() => void remote.refetch()}
      >
        Try again
      </Button>
    );

  // A record's dialog lives in the collection's address, so a page's block can link straight to it
  const openRecord = useCallback(
    (record: string | undefined) => {
      if (collectionKey)
        void routerNavigate({
          to: "/collections/$key",
          params: { key: collectionKey },
          search: record ? { record } : {},
          replace: true,
        });
    },
    [collectionKey, routerNavigate],
  );

  // A person's panel lives in the People address too, so a refresh keeps it open
  const openPerson = useCallback(
    (person: string | undefined) =>
      void routerNavigate({ to: "/people", search: person ? { person } : {}, replace: true }),
    [routerNavigate],
  );

  const navigate = (next: WorkspaceLocation) =>
    routerNavigate(next ? workspaceLink(next) : { to: "/services", search: servicesSearch });

  const signOut = async () => {
    setSigningOut(true);

    try {
      const failure = await onSignOut();

      if (failure) setError(failure);
    } finally {
      setSigningOut(false);
    }
  };

  const crumbs: Crumb[] = [
    onSitePages
      ? { label: "Site pages", render: <Link to="/site-pages" /> }
      : onCategories
        ? { label: "Categories", render: <Link to="/categories" /> }
        : onReviews
          ? { label: "Review queue", render: <Link to="/reviews" /> }
          : onCollections
            ? { label: "Collections", render: <Link to="/collections" /> }
            : onPeople
              ? { label: "People", render: <Link to="/people" /> }
              : { label: "Services", render: <Link to="/services" search={servicesSearch} /> },
  ];

  const workspaceName = sitePageId ? sitePage?.title : serviceName;

  if (workspaceName)
    crumbs.push({ label: <span className="block max-w-100 truncate">{workspaceName}</span> });

  const leave = usePageLeaveGuard({
    getPages,
    activeId: documentId,
    discard: discardPages,
    onSignOut: signOut,
  });

  return (
    <div className="isolate flex min-h-dvh flex-col bg-grey-10 text-ink">
      <ScreenTitle
        names={
          missing
            ? ["Document not found"]
            : onSitePages
              ? [sitePage?.title, "Site pages"]
              : location
                ? [place.document, serviceName]
                : onReviews
                  ? reviewing
                    ? ["Review change", "Review queue"]
                    : ["Review queue"]
                  : onHistory
                    ? ["Page history"]
                    : [
                        onCategories
                          ? "Categories"
                          : onCollections
                            ? "Collections"
                            : onPeople
                              ? "People"
                              : "Services",
                      ]
        }
      />
      <a
        href="#workspace-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("workspace-content")?.focus();
        }}
        className="sr-only z-popup bg-white px-4 py-3 focus:not-sr-only focus:fixed focus:start-2 focus:top-2"
      >
        Skip to content
      </a>
      <header>
        <Bar.Root tone="dark" className="font-semibold">
          {!appNav.wide && (
            <Sidebar.Toggle sidebar={appNav} variant="inverse" icon={<List />}>
              Menu
            </Sidebar.Toggle>
          )}
          <GovbbLogo fit="height" className="h-6 shrink-0" />
          <Bar.Crumbs crumbs={crumbs} />
          <Bar.Actions>
            <YourAccess api={api} email={email} />
            <Button
              variant="inverse"
              pending={signingOut}
              pendingLabel="Signing out…"
              onClick={leave.requestSignOut}
            >
              Sign out
            </Button>
          </Bar.Actions>
        </Bar.Root>
      </header>
      {notice && (
        <Banner tone="error" layout="strip">
          {notice}
        </Banner>
      )}
      {error && (
        <Banner tone="error" layout="strip">
          {error}
        </Banner>
      )}
      {readOnly && recordsReadOnly && (
        <Banner tone="info" layout="strip">
          {READ_ONLY}
        </Banner>
      )}
      {unchecked && (
        <Banner
          tone="warning"
          layout="strip"
          actions={
            <Button
              variant="secondary"
              pending={permissionsRead.isFetching}
              pendingLabel="Checking permissions…"
              onClick={(event) => {
                const button = event.currentTarget;

                void permissionsRead.refetch().then(({ data }) => {
                  // Read, its notice goes, and this button with it: the content takes the focus
                  if (data && document.activeElement === button) content.current?.focus();
                });
              }}
            >
              Try again
            </Button>
          }
        >
          {UNCHECKED} Changes only approvers can make are off until we can.
        </Banner>
      )}
      <div className="flex flex-1">
        <AppNav
          sidebar={appNav}
          rail={!!location}
          servicesSearch={servicesSearch}
          people={permissions?.includes("people:read") ?? false}
        />
        {servicePages && (
          <ServiceNav
            sidebar={sidebar}
            serviceId={location.serviceId}
            rows={remote.data ? rows : listed ? listedServiceRows(listed) : []}
            loading={!remote.data}
            selectedId={documentId}
            stores={stores}
            onAdd={() => openDialog("page")}
            onDelete={() => openDialog("delete")}
            readOnly={readOnly ? "You need the editor role to add or delete pages." : undefined}
            deleteBlocked={
              selected && remote.data?.pages.some((page) => page.parent_id === selected.id)
                ? "Delete or move the pages under this page first."
                : publicDeleteBlocked(
                    remote.data?.pages.find((page) => page.id === selected?.id)?.visibility,
                  )
            }
          />
        )}
        <main
          ref={content}
          id="workspace-content"
          tabIndex={-1}
          className="min-w-0 flex-1 outline-none"
        >
          {/* Keep the sidebar toggle reachable before a page is selected. */}
          {showPages && !selected && <Bar.Root>{showPages}</Bar.Root>}
          {missing && (
            <EmptyState
              kind="not-found"
              size="page"
              title="Document not found"
              description="It may have been deleted, or the address may be wrong."
              actions={
                sitePageId ? (
                  <TextLink render={<Link to="/site-pages" />}>Back to site pages</TextLink>
                ) : (
                  <TextLink render={<Link to="/services" search={servicesSearch} />}>
                    Back to services
                  </TextLink>
                )
              }
            />
          )}
          {!missing && location && remote.isPending && (
            <LoadingState size="page" label={documentId ? "Loading page…" : "Loading service…"} />
          )}
          {!missing && location && remote.isError && remote.data && (
            <Banner
              tone={serviceStatus === 401 || serviceStatus === 403 ? "error" : "warning"}
              layout="strip"
              actions={serviceRecovery}
            >
              {serviceStatus === 401
                ? "Your session has ended. Download unsaved changes before signing in again."
                : serviceStatus === 403
                  ? "You no longer have access to this service. Download a copy to keep any unsaved changes."
                  : "We could not refresh this service. Showing the last loaded version; your edits are unchanged."}
            </Banner>
          )}
          {!missing && location && remote.isError && !remote.data && (
            <EmptyState
              tone="error"
              size="page"
              title="We could not load this service"
              description={
                serviceStatus === 401
                  ? "Your session has ended. Sign in again to load this service."
                  : serviceStatus === 403
                    ? "You do not have access to this service."
                    : "Check your connection, then try again."
              }
              actions={serviceRecovery}
            />
          )}
          {onSitePages && !sitePageId && (
            <section>
              <SitePagesScreen api={api} />
            </section>
          )}
          {!location && onCategories && (
            <section>
              <CategoriesScreen
                api={api}
                readOnly={!categorizer}
                why={
                  unchecked
                    ? UNCHECKED
                    : permissions && !categorizer
                      ? "Only approvers can add, change, move or delete categories."
                      : undefined
                }
              />
            </section>
          )}
          {!location && onPeople && (
            <section>
              <PeopleScreen api={api} person={peopleSearch?.person} onPerson={openPerson} />
            </section>
          )}
          {!location && onCollections && (
            <section>
              {collectionKey ? (
                <CollectionScreen
                  key={collectionKey}
                  api={api}
                  collectionKey={collectionKey}
                  record={collectionSearch?.record}
                  onRecord={openRecord}
                  readOnly={recordsReadOnly}
                />
              ) : (
                <CollectionsScreen
                  api={api}
                  readOnly={!collector}
                  why={
                    unchecked
                      ? UNCHECKED
                      : permissions && !collector
                        ? "Only admins and approvers can add collections."
                        : undefined
                  }
                />
              )}
            </section>
          )}
          {!location && onReviews && (
            <section className="mx-auto w-full max-w-300 px-4 py-10 sm:px-6">
              <Suspense
                fallback={
                  <LoadingState
                    label={reviewing ? "Loading the change…" : "Loading the review queue…"}
                  />
                }
              >
                {reviewing ? (
                  <ReviewScreen
                    key={reviewing}
                    api={api}
                    pageId={reviewing}
                    selfApproval={selfApproval}
                  />
                ) : (
                  <ReviewQueueScreen api={api} />
                )}
              </Suspense>
            </section>
          )}
          {!location && onHistory && params.pageId && (
            <section className="mx-auto w-full max-w-300 px-4 py-10 sm:px-6">
              <HistoryScreen
                key={params.pageId}
                api={api}
                pageId={params.pageId}
                serviceId={historySearch.service}
              />
            </section>
          )}
          {!location &&
            !onSitePages &&
            !onCategories &&
            !onCollections &&
            !onPeople &&
            !onReviews &&
            !onHistory && (
              <section>
                <ServicesList
                  api={api}
                  search={listSearch ?? {}}
                  onSearch={(search) => {
                    setServicesSearch(search);
                    void routerNavigate({ to: "/services", search, replace: true });
                  }}
                  onCreate={() => openDialog("service")}
                  readOnly={readOnly}
                />
              </section>
            )}
          {!missing && remote.data && location && !documentId && (
            <EmptyState
              size="page"
              icon={<Files />}
              title={remote.data.service.title}
              description="Choose a document or add one to this service."
              actions={
                <Button variant="accent" disabled={readOnly} onClick={() => openDialog("page")}>
                  Add document
                </Button>
              }
            />
          )}
          {panes.map((id) => (
            <section
              key={id}
              hidden={missing || id !== activePageId}
              inert={missing || id !== activePageId}
              aria-label={
                rows.find((row) => row.document.id === id)?.document.title ??
                (id === sitePageId ? sitePage?.title : undefined) ??
                "Page from the content API"
              }
            >
              <Suspense fallback={<LoadingState size="page" label="Loading page…" />}>
                <RemotePagePane
                  api={api}
                  id={id}
                  active={!missing && id === activePageId}
                  onSession={trackPageSession}
                  sessions={sessions}
                  nav={
                    id === sitePageId ? (
                      <>
                        <TextLink
                          className="inline-flex min-h-11 items-center text-14"
                          render={
                            <Link to="/history/$pageId" params={{ pageId: id }} search={{}} />
                          }
                        >
                          Page history
                        </TextLink>
                        {/* Held back rather than disabled, so the toolbar still reaches it and reads out why */}
                        <Button
                          aria-disabled={!!sitePageBlocked || undefined}
                          aria-describedby={sitePageBlocked ? sitePageReason : undefined}
                          onClick={() => openDialog("delete")}
                        >
                          Delete page
                        </Button>
                        {sitePageBlocked && (
                          <span id={sitePageReason} className="text-14 text-muted">
                            {sitePageBlocked}
                          </span>
                        )}
                      </>
                    ) : (
                      showPages
                    )
                  }
                />
              </Suspense>
            </section>
          ))}
        </main>
      </div>
      {leave.dialog}
      {shown === "service" && (
        <CreateRemoteServiceDialog
          key={opened}
          api={api}
          open={dialog === "service"}
          onClose={() => setDialog(null)}
          onDone={(id) => {
            setDialog(null);
            void navigate({ serviceId: id, documentId: id });
          }}
        />
      )}
      {shown === "page" && remote.data && location && (
        <CreateRemotePageDialog
          key={opened}
          api={api}
          open={dialog === "page"}
          detail={remote.data}
          onClose={() => setDialog(null)}
          onDone={(id) => {
            setDialog(null);
            void navigate({ serviceId: location.serviceId, documentId: id });
          }}
        />
      )}
      {shown === "delete" && deleting && (
        <DeleteRemotePageDialog
          key={opened}
          api={api}
          open={dialog === "delete"}
          page={deleting}
          focusAfter={content}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            discardPages([deleting.id]);
            void (sitePageId
              ? routerNavigate({ to: "/site-pages" })
              : navigate(
                  !location || deleting.id === location.serviceId
                    ? undefined
                    : { serviceId: location.serviceId, documentId: location.serviceId },
                ));
          }}
        />
      )}
    </div>
  );
}
