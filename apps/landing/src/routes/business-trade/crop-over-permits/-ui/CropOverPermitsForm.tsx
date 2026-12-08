import {
  Button,
  ButtonGroup,
  Checkbox,
  CheckboxGroup,
  ErrorSummary,
  Heading,
  Link,
  LinkButton,
  ServiceHeading,
  ShowHide,
  Text,
} from '@govtech-bb/react'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { trackEvent } from '@/lib/analytics'
import { HelpfulBox } from '../../../../components/HelpfulBox'
import {
  EVENT_TYPE_LABELS,
  PERMITS,
  SIZE_LABELS,
  VENUE_LABELS,
} from '../-lib/permits'
import type { FeatureFlag, Permit, VenueFlag } from '../-lib/permits'
import {
  EMPTY_FEATURES,
  getActivePermits,
  renumberSteps,
} from '../-lib/compute'
import type { Features } from '../-lib/compute'

type Step = 'q-event' | 'q-venue' | 'q-size' | 'q-features' | 'result'

type EventType = 'fete' | 'concert' | 'vending' | 'mas' | 'cruise' | 'market'
type SizeBucket = 'small' | 'medium' | 'large'

const SERVICE_PATH_SPLAT = 'business-trade/crop-over-permits'
const SERVICE_TITLE = 'Find the permits you need for a Crop Over event'

const URGENCY_CLASSES: Record<Permit['urgency'], string> = {
  urgent: 'text-red-80',
  amber: 'text-yellow-80',
  green: 'text-green-80',
  normal: 'text-grey-70',
}

interface CardOption<T extends string> {
  value: T
  title: string
  hint: string
}

const EVENT_OPTIONS: Array<CardOption<EventType>> = [
  {
    value: 'fete',
    title: 'A fete or party',
    hint: 'All-inclusive, cooler fete, breakfast party, beach party',
  },
  {
    value: 'concert',
    title: 'A concert or show',
    hint: 'Live music, soca show, calypso competition, stage performance',
  },
  {
    value: 'vending',
    title: 'Food or craft vending',
    hint: 'Selling food, drinks, or crafts at a Crop Over event',
  },
  {
    value: 'mas',
    title: 'A mas band',
    hint: 'Organising a Kadooment band or costume section',
  },
  {
    value: 'cruise',
    title: 'A boat cruise',
    hint: 'Party cruise, sunset sail, event on water',
  },
  {
    value: 'market',
    title: 'A market or fair',
    hint: 'Multi-vendor market, craft fair, cultural exhibition',
  },
]

const VENUE_OPTIONS: Array<CardOption<VenueFlag>> = [
  {
    value: 'private',
    title: 'A private venue',
    hint: 'Restaurant, club, event space, private property',
  },
  {
    value: 'beach',
    title: 'A beach or park',
    hint: 'National Conservation Commission (NCC)-managed beach, public park, Spring Garden Highway',
  },
  {
    value: 'road',
    title: 'A public road or open area',
    hint: 'Street party, roadside, car park, open public space',
  },
  {
    value: 'water',
    title: 'On the water',
    hint: 'Harbour, Careenage, open sea',
  },
]

const SIZE_OPTIONS: Array<CardOption<SizeBucket>> = [
  { value: 'small', title: 'Under 200', hint: 'Small, intimate event' },
  { value: 'medium', title: '200 to 1,000', hint: 'Mid-size fete or show' },
  { value: 'large', title: 'Over 1,000', hint: 'Large event or major fete' },
]

const FEATURE_OPTIONS: Array<{ id: FeatureFlag; label: string }> = [
  { id: 'music', label: 'I am playing music — live or through a DJ' },
  { id: 'alcohol', label: 'I will be selling or serving alcohol' },
  { id: 'food', label: 'I am preparing or selling food' },
  {
    id: 'stage',
    label: 'I am putting up a stage, tent, or temporary structure',
  },
  { id: 'tickets', label: 'I am selling tickets or charging entry' },
  { id: 'pyro', label: 'I am using pyrotechnics or fireworks' },
  { id: 'copyright', label: 'I am playing recorded or copyrighted music' },
]

function ServiceTitle() {
  return (
    <div className="border-blue-20 border-l-4 py-xs pl-s">
      <Text as="p" className="text-grey-70">
        {SERVICE_TITLE}
      </Text>
    </div>
  )
}

interface OptionCardProps<T extends string> {
  name: string
  option: CardOption<T>
  selected: boolean
  invalid: boolean
  onChange: (value: T) => void
}

function OptionCard<T extends string>({
  name,
  option,
  selected,
  invalid,
  onChange,
}: OptionCardProps<T>) {
  return (
    <label
      className={`flex min-h-14 cursor-pointer items-start gap-s rounded-sm border-2 p-s transition-colors hover:border-teal-80 hover:bg-teal-10 ${
        selected
          ? 'border-teal-80 bg-teal-10'
          : invalid
            ? 'border-red-80'
            : 'border-grey-20'
      }`}
    >
      <input
        checked={selected}
        className="mt-1 h-5 w-5 shrink-0 accent-teal-80"
        id={`${name}-${option.value}`}
        name={name}
        onChange={() => onChange(option.value)}
        type="radio"
        value={option.value}
      />
      <span>
        <span className="block font-bold text-body-sm">{option.title}</span>
        <span className="mt-1 block text-body-sm text-grey-70">
          {option.hint}
        </span>
      </span>
    </label>
  )
}

function savePdf() {
  if (typeof window === 'undefined') return
  const detailsList = Array.from(document.querySelectorAll('details'))
  const previouslyOpen = detailsList.map((d) => d.open)
  for (const d of detailsList) {
    d.open = true
  }
  const restore = () => {
    detailsList.forEach((d, i) => {
      d.open = previouslyOpen[i]
    })
    window.removeEventListener('afterprint', restore)
  }
  window.addEventListener('afterprint', restore)
  window.print()
}

/** `permits`: the permits with their details from api_v2 (#3209); the in-code ones by default. */
export function CropOverPermitsForm({
  permits = PERMITS,
}: {
  permits?: Array<Permit>
}) {
  const navigate = useNavigate()
  const [step, setStep] = useState<Step>('q-event')
  const [eventType, setEventType] = useState<EventType | ''>('')
  const [venue, setVenue] = useState<VenueFlag | ''>('')
  const [size, setSize] = useState<SizeBucket | ''>('')
  const [features, setFeatures] = useState<Features>(EMPTY_FEATURES)

  const [eventError, setEventError] = useState('')
  const [venueError, setVenueError] = useState('')
  const [sizeError, setSizeError] = useState('')

  // One step view per question shown: the ref survives StrictMode's second
  // effect run. The result step sends tool-result instead.
  const viewedStep = useRef<Step | null>(null)
  useEffect(() => {
    if (viewedStep.current === step) return
    viewedStep.current = step
    if (step !== 'result') {
      trackEvent('tool-step-view', { tool: 'crop-over-permits', step })
    }
  }, [step])

  const go = (next: Step) => {
    setStep(next)
    if (typeof window !== 'undefined') window.scrollTo({ top: 0 })
  }

  function submitEvent() {
    setEventError('')
    if (!eventType) {
      setEventError('Select the type of event you are putting on')
      trackEvent('tool-error', {
        tool: 'crop-over-permits',
        step: 'q-event',
        error: 'required',
      })
      return
    }
    if (eventType === 'cruise') {
      setVenue('water')
      go('q-size')
      return
    }
    go('q-venue')
  }

  function submitVenue() {
    setVenueError('')
    if (!venue) {
      setVenueError('Select where you are holding the event')
      trackEvent('tool-error', {
        tool: 'crop-over-permits',
        step: 'q-venue',
        error: 'required',
      })
      return
    }
    go('q-size')
  }

  function submitSize() {
    setSizeError('')
    if (!size) {
      setSizeError('Select how many people you are expecting')
      trackEvent('tool-error', {
        tool: 'crop-over-permits',
        step: 'q-size',
        error: 'required',
      })
      return
    }
    go('q-features')
  }

  function showPermits() {
    trackEvent('tool-result', {
      tool: 'crop-over-permits',
      outcome: 'checklist',
      event: eventType,
      venue,
      permits: getActivePermits(venue || null, features, permits).length,
    })
    go('result')
  }

  const activePermits =
    step === 'result' && venue ? getActivePermits(venue, features, permits) : []
  const renumbered = renumberSteps(activePermits)
  const subtitle = [
    eventType ? EVENT_TYPE_LABELS[eventType] : null,
    venue ? VENUE_LABELS[venue] : null,
    size ? SIZE_LABELS[size] : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="govbb-width-container govbb-main-wrapper">
      {step === 'q-event' && (
        <form
          className="flex flex-col gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            submitEvent()
          }}
        >
          {eventError && (
            <ErrorSummary
              errors={[{ href: '#event-fete', label: eventError }]}
              title="There is a problem"
            />
          )}
          <ServiceHeading service={SERVICE_TITLE}>
            What are you putting on?
          </ServiceHeading>
          <fieldset className="flex flex-col gap-xs">
            <legend className="sr-only">Choose one</legend>
            {EVENT_OPTIONS.map((option) => (
              <OptionCard
                invalid={Boolean(eventError)}
                key={option.value}
                name="event"
                onChange={setEventType}
                option={option}
                selected={eventType === option.value}
              />
            ))}
          </fieldset>
          <ButtonGroup>
            <Button
              onClick={() =>
                navigate({
                  to: '/$',
                  params: { _splat: SERVICE_PATH_SPLAT },
                })
              }
              type="button"
              variant="secondary"
            >
              Previous
            </Button>
            <Button type="submit">Continue</Button>
          </ButtonGroup>
        </form>
      )}

      {step === 'q-venue' && (
        <form
          className="flex flex-col gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            submitVenue()
          }}
        >
          {venueError && (
            <ErrorSummary
              errors={[{ href: '#venue-private', label: venueError }]}
              title="There is a problem"
            />
          )}
          <ServiceHeading service={SERVICE_TITLE}>
            Where are you holding it?
          </ServiceHeading>
          <fieldset className="flex flex-col gap-xs">
            <legend className="sr-only">Choose one</legend>
            {VENUE_OPTIONS.map((option) => (
              <OptionCard
                invalid={Boolean(venueError)}
                key={option.value}
                name="venue"
                onChange={setVenue}
                option={option}
                selected={venue === option.value}
              />
            ))}
          </fieldset>
          <ButtonGroup>
            <Button
              onClick={() => go('q-event')}
              type="button"
              variant="secondary"
            >
              Previous
            </Button>
            <Button type="submit">Continue</Button>
          </ButtonGroup>
        </form>
      )}

      {step === 'q-size' && (
        <form
          className="flex flex-col gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            submitSize()
          }}
        >
          {sizeError && (
            <ErrorSummary
              errors={[{ href: '#size-small', label: sizeError }]}
              title="There is a problem"
            />
          )}
          <ServiceHeading service={SERVICE_TITLE}>
            How many people are you expecting?
          </ServiceHeading>
          <fieldset className="flex flex-col gap-xs">
            <legend className="sr-only">Choose one</legend>
            {SIZE_OPTIONS.map((option) => (
              <OptionCard
                invalid={Boolean(sizeError)}
                key={option.value}
                name="size"
                onChange={setSize}
                option={option}
                selected={size === option.value}
              />
            ))}
          </fieldset>
          <ButtonGroup>
            <Button
              onClick={() => go(eventType === 'cruise' ? 'q-event' : 'q-venue')}
              type="button"
              variant="secondary"
            >
              Previous
            </Button>
            <Button type="submit">Continue</Button>
          </ButtonGroup>
        </form>
      )}

      {step === 'q-features' && (
        <form
          className="flex flex-col gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            showPermits()
          }}
        >
          <ServiceHeading service={SERVICE_TITLE}>
            Tell us what's happening at your event
          </ServiceHeading>
          <Text as="p" size="body">
            Tick everything that applies. Leave blank any that do not.
          </Text>
          <CheckboxGroup legend="Select all that apply">
            {FEATURE_OPTIONS.map(({ id, label }) => (
              <Checkbox
                checked={features[id]}
                id={`feat-${id}`}
                key={id}
                label={label}
                onChange={(event) => {
                  // Read before the updater runs — React nulls currentTarget
                  // once the handler returns.
                  const { checked } = event.currentTarget
                  setFeatures((prev) => ({ ...prev, [id]: checked }))
                }}
              />
            ))}
          </CheckboxGroup>
          <ButtonGroup>
            <Button
              onClick={() => go('q-size')}
              type="button"
              variant="secondary"
            >
              Previous
            </Button>
            <Button type="submit">Show my permits</Button>
          </ButtonGroup>
        </form>
      )}

      {step === 'result' && (
        <div className="flex flex-col gap-6">
          <ServiceTitle />

          <div className="rounded-sm bg-blue-40 p-m text-white-00">
            <Heading as="h2" className="text-white-00">
              Your permit checklist
            </Heading>
            <Text as="p" className="mt-1 text-white-00" size="body">
              {subtitle || '—'}
            </Text>
            <p className="mt-3 font-bold text-3xl text-yellow-40">
              {activePermits.length}{' '}
              <span className="font-normal text-body-sm text-white-00">
                {activePermits.length === 1 ? 'permit' : 'permits'}
              </span>
            </p>
          </div>

          <div className="border-blue-40 border-l-4 bg-blue-10 p-4">
            <Text as="p" size="body">
              Apply in the order each permit appears. Start now and complete
              applications no later than <strong>May or early June</strong>.
              We've marked the most urgent permits to help you prioritise.
            </Text>
          </div>

          <ol className="flex flex-col gap-4">
            {renumbered.map(({ permit, displayStep }) => (
              <PermitCard
                displayStep={displayStep}
                key={permit.name}
                permit={permit}
              />
            ))}
          </ol>

          <div className="border-grey-20 border-l-4 pl-s text-grey-70">
            <Text as="p" className="text-black-00" size="body">
              <strong>Worth knowing</strong>
            </Text>
            <Text as="p" className="mt-2 text-grey-70" size="body">
              This guidance is based on publicly available information and is
              indicative only. Requirements can change — always confirm with
              each agency before you apply. This is not legal advice.
            </Text>
          </div>

          <div className="flex flex-wrap gap-3 print:hidden">
            <Button onClick={savePdf} type="button">
              Save checklist as PDF
            </Button>
          </div>

          <div className="print:hidden">
            <HelpfulBox />
          </div>
        </div>
      )}
    </div>
  )
}

function PermitCard({ permit }: { permit: Permit; displayStep: number }) {
  const track = (action: string) =>
    trackEvent('tool-action', {
      tool: 'crop-over-permits',
      action,
      target: permit.id,
    })
  return (
    <li className="rounded-sm border border-grey-20 p-s">
      <div className="flex items-start gap-s">
        <div className="flex-1">
          <Heading as="h3">
            {permit.link ? (
              <Link
                href={permit.link}
                onClick={() => track('agency-link')}
                rel="noopener noreferrer"
                target="_blank"
              >
                {permit.name}
              </Link>
            ) : (
              permit.name
            )}
          </Heading>
          <Text as="p" className="mt-1 text-grey-70" size="body">
            {permit.agency}
          </Text>
          <p
            className={`mt-2 font-bold text-body-sm ${URGENCY_CLASSES[permit.urgency]}`}
          >
            {permit.lead}
          </p>
        </div>
      </div>

      <div className="mt-s">
        <ShowHide
          summary={
            permit.hasFees
              ? 'Documents and fees required'
              : 'Documents required'
          }
        >
          <ul className="list-disc space-y-2 pl-7">
            {permit.docs.map((doc) => (
              <li key={doc}>{doc}</li>
            ))}
          </ul>
          {(permit.applyOnline || permit.applyInPerson) && (
            <div className="mt-4 border-blue-20 border-t pt-4">
              <Text
                as="p"
                className="mb-2 font-bold text-grey-70 uppercase tracking-wider"
                size="body-sm"
              >
                How to apply
              </Text>
              {permit.applyOnline && (
                <div className="mb-3">
                  <LinkButton
                    href={permit.applyOnline}
                    onClick={() => track('apply-online')}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    Apply online
                  </LinkButton>
                </div>
              )}
              {permit.applyInPerson && (
                <Text as="p" size="body">
                  {permit.applyInPerson.address}
                  {permit.applyInPerson.tel && (
                    <>
                      <br />
                      Tel:{' '}
                      <strong>
                        <Link
                          href={`tel:+1${permit.applyInPerson.tel.replace(/\D/g, '')}`}
                          onClick={() => track('call')}
                        >
                          {permit.applyInPerson.tel}
                        </Link>
                      </strong>
                    </>
                  )}
                  {permit.applyInPerson.email && (
                    <>
                      <br />
                      Email: <strong>{permit.applyInPerson.email}</strong>
                    </>
                  )}
                  {permit.applyInPerson.note && (
                    <>
                      <br />
                      {permit.applyInPerson.note}
                    </>
                  )}
                </Text>
              )}
            </div>
          )}
        </ShowHide>
      </div>
    </li>
  )
}
