import type { BaseUIEvent } from "@base-ui/react/types";
import { Checks, Database, FileText, Files, Folders, Question, Users } from "@phosphor-icons/react";
import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, type MouseEvent } from "react";
import type { DrawerPanel } from "../ui/drawer";
import { Sidebar } from "../ui/sidebar";
import type { ServicesSearch } from "./services-search";
import { Tour, useTour } from "./tour";

/** The editor's grouped menu: a rail beside service pages, a drawer on narrow screens. Help at its foot plays the tour. */
export function AppNav({
  sidebar,
  rail,
  servicesSearch,
  people = false,
}: {
  /** Whether it shows, beside the page or as a drawer: `useSidebar`. */
  sidebar: DrawerPanel;
  rail: boolean;
  /** The Services list's search, filters and page, kept as the author left them. */
  servicesSearch: ServicesSearch;
  /** Whether the person may see who has signed in, and so People is offered. */
  people?: boolean;
}) {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const tour = useTour();
  const help = useRef<HTMLButtonElement>(null);
  const { wide, setOpen } = sidebar;

  // On a narrow screen the tour's steps are in the drawer, so it opens for them
  useEffect(() => {
    if (tour.open && !wide) setOpen(true);
  }, [tour.open, wide, setOpen]);

  return (
    <Sidebar.Root
      // Closing the drawer leaves the tour in it
      sidebar={{
        ...sidebar,
        setOpen: (open) => {
          if (!open) tour.endTour();
          setOpen(open);
        },
      }}
      label="Menu"
      rail={rail}
      footer={
        <Sidebar.Group>
          <Sidebar.Item
            icon={<Question />}
            render={
              <button
                ref={help}
                type="button"
                data-tour="help"
                className="cursor-pointer text-start"
                onClick={(event: BaseUIEvent<MouseEvent<HTMLButtonElement>>) => {
                  // In the drawer, it stays open for the tour
                  event.preventBaseUIHandler();
                  tour.startTour();
                }}
              />
            }
          >
            Help
          </Sidebar.Item>
        </Sidebar.Group>
      }
    >
      <Sidebar.Content>
        <Sidebar.Group label="Content">
          <Sidebar.Item
            icon={<Files />}
            current={path === "/services" || path.startsWith("/services/")}
            render={<Link to="/services" search={servicesSearch} data-tour="services" />}
          >
            Services
          </Sidebar.Item>
          <Sidebar.Item
            icon={<FileText />}
            current={path === "/site-pages" || path.startsWith("/site-pages/")}
            render={<Link to="/site-pages" data-tour="site-pages" />}
          >
            Site pages
          </Sidebar.Item>
          <Sidebar.Item
            icon={<Checks />}
            current={path === "/reviews" || path.startsWith("/reviews/")}
            render={<Link to="/reviews" data-tour="reviews" />}
          >
            Review queue
          </Sidebar.Item>
        </Sidebar.Group>
        <Sidebar.Group label="Manage">
          <Sidebar.Item
            icon={<Folders />}
            current={path === "/categories"}
            render={<Link to="/categories" data-tour="categories" />}
          >
            Categories
          </Sidebar.Item>
          <Sidebar.Item
            icon={<Database />}
            current={path === "/collections" || path.startsWith("/collections/")}
            render={<Link to="/collections" data-tour="collections" />}
          >
            Collections
          </Sidebar.Item>
          {people && (
            <Sidebar.Item
              icon={<Users />}
              current={path === "/people"}
              render={<Link to="/people" data-tour="people" />}
            >
              People
            </Sidebar.Item>
          )}
        </Sidebar.Group>
      </Sidebar.Content>
      <Tour finalFocus={help} />
    </Sidebar.Root>
  );
}
