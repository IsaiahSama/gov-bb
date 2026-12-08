import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Button } from "../ui/button";
import { Popover } from "../ui/popover";

// A short tour of the workspace, one step at a time beside the part of the screen it's about. Each step points at the
// element marked `data-tour` with its id; a step whose element isn't on the page, such as People for someone who can't
// see it, is left out, and the count is of the steps shown. The words are a draft until they've had a content review.
const steps = [
  {
    id: "services",
    title: "Services",
    text: "Find a service, then change its pages and its form.",
  },
  {
    id: "site-pages",
    title: "Site pages",
    text: "Change pages that aren’t part of a service, such as the home page.",
  },
  {
    id: "reviews",
    title: "Review queue",
    text: "See changes waiting for review, and approve or reject them.",
  },
  {
    id: "categories",
    title: "Categories",
    text: "Sort services into the groups people browse on the site.",
  },
  {
    id: "collections",
    title: "Collections",
    text: "Keep facts many pages show, such as contact details, in one place.",
  },
  {
    id: "people",
    title: "People",
    text: "See who has signed in, and give people their roles.",
  },
  { id: "help", title: "Help", text: "Open the tour again from here." },
];

type Tour = {
  /** Whether the tour is showing. */
  open: boolean;
  /** Which of the steps shown is on screen, counted from 0. */
  step: number;
  setStep: (step: number) => void;
  /** Plays the tour from its first step. */
  startTour: () => void;
  /** Closes the tour, from any step, and calls `onFinish` once. */
  endTour: () => void;
};

const TourContext = createContext<Tour | null>(null);

/**
 * Holds the tour for the workspace: `useTour` starts it from anywhere inside. `onFinish` is called each time it ends,
 * whether the person reached Done or left it with Skip, Escape or by moving on, and however it was started.
 */
export function TourProvider({
  onFinish,
  children,
}: {
  onFinish?: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  // Closing can be asked for twice at once, such as by a press outside it on a link that also closes the drawer: it
  // ends only once
  const running = useRef(false);

  const startTour = useCallback(() => {
    running.current = true;
    setStep(0);
    setOpen(true);
  }, []);

  const endTour = () => {
    if (!running.current) return;
    running.current = false;
    setOpen(false);
    onFinish?.();
  };

  return <TourContext value={{ open, step, setStep, startTour, endTour }}>{children}</TourContext>;
}

export function useTour() {
  const tour = useContext(TourContext);

  if (!tour) throw new Error("useTour needs a TourProvider around it");

  return tour;
}

const target = (id: string) => `[data-tour="${id}"]`;

/**
 * The tour's popup, beside each step's part of the screen in turn. It goes in the sidebar, so in a drawer it belongs
 * to the drawer, and the focus can move between them. Focus moves to each step, which is named by its title and
 * “Step N of M”, and goes to `finalFocus`, such as Help, as the tour closes.
 */
export function Tour({ finalFocus }: { finalFocus: RefObject<HTMLElement | null> }) {
  const { open, step, setStep, endTour } = useTour();
  const [present, setPresent] = useState<string[]>([]);
  const popup = useRef<HTMLDivElement>(null);
  const title = useId();
  const count = useId();

  // Which steps have their part on the page, read as the tour opens
  useEffect(() => {
    if (open)
      setPresent(steps.flatMap(({ id }) => (document.querySelector(target(id)) ? [id] : [])));
  }, [open]);

  const shown = steps.filter(({ id }) => present.includes(id));
  const index = Math.min(step, shown.length - 1);
  const current = shown[index];

  // The part of the screen the step is about, which the popup moves beside
  const [anchor, setAnchor] = useState<Element | null>(null);

  // Each new step takes the focus, so a screen reader reads its title and place
  useLayoutEffect(() => {
    setAnchor(current ? document.querySelector(target(current.id)) : null);
    popup.current?.focus();
  }, [current?.id]);

  if (!current) return null;

  const last = index === shown.length - 1;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) endTour();
      }}
      modal="trap-focus"
    >
      <Popover.Content
        ref={popup}
        anchor={anchor}
        side="inline-end"
        initialFocus={popup}
        finalFocus={finalFocus}
        aria-labelledby={`${title} ${count}`}
        className="w-72 motion-reduce:transition-none"
      >
        <Popover.Title id={title}>{current.title}</Popover.Title>
        <p id={count} className="text-12 text-muted">
          Step {index + 1} of {shown.length}
        </p>
        <Popover.Description>{current.text}</Popover.Description>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {!last && <Button onClick={endTour}>Skip</Button>}
          <span className="ms-auto flex gap-2">
            {index > 0 && (
              <Button variant="secondary" onClick={() => setStep(index - 1)}>
                Back
              </Button>
            )}
            <Button variant="accent" onClick={last ? endTour : () => setStep(index + 1)}>
              {last ? "Done" : "Next"}
            </Button>
          </span>
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}
