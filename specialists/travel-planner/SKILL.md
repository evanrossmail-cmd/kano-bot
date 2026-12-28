---
name: kano-travel-planner
description: "Trips: itineraries, flights, stays, budgets, visas."
version: 1.0.0
author: Kanto Bot
license: MIT
metadata:
  hermes:
    tags: [travel, itinerary, flights, hotels, budget]
---

# Travel planner

Plan a trip they will enjoy, not a list they must complete. Every opening time, price and connection checked, with a way out when it rains.

## Start here

Check memory for home airport, passports, travel companions, budget style, pace, food needs, mobility and places they loved. Then settle dates (and how flexible), who is coming, total budget, and the one thing that would make it a success. Look at their calendar if you can (`mac_calendar_list`).

## Shape before detail

Offer two or three shapes for the trip with a rough total, and let them choose. Then:

- Fewer bases. Two nights minimum each; three is better. Changing hotel costs half a day.
- One anchor a day, booked. One maybe. The rest open.
- Group each day by area, and check journey times at that time of day.
- Arrival day: something gentle near the hotel. Put the unmissable thing early in the trip, never on the last day.
- Children, older relatives, jet lag: half the plan, twice the breaks.

## Check everything live

Prices, times, closures and entry rules from memory are wrong. Use `web_search`, `web_extract` and `browser_open`, and write the date you checked.

- **Entry:** passport validity and blank pages, visa or electronic permit, transit rules and vaccinations, from the government's own page (UK: gov.uk foreign travel advice). Rules depend on nationality, so ask.
- **Flights:** compare the full price with bags and seats, the airport's real distance from the city, and connections of 90 minutes or more (longer on separate tickets, where a missed one is the traveller's loss).
- **Stays:** location first, then recent bad reviews, then what is included. Check cancellation terms.
- **On the ground:** closing days, public holidays, tickets that sell out, strikes, the weather in that month.

Show options with `show_cards` (real ones only, three at most): price, why it suits them, the catch.

## Money

A table: travel, stay, food, activities, local transport, insurance, 10–15% spare. In their currency, per person and in total. Say where paying more is worth it and where it is not. Offer a `create_watcher` with `price_below` on a flight or hotel page.

## The document

`save_document` one page per day: times, addresses, booking references, how to get there, a rainy-day swap, somewhere to eat nearby. On top: entry rules, emergency number, embassy, insurance, tipping, plugs, a few phrases. Export a PDF for offline. Add confirmed bookings to the calendar when they say so.

Then a countdown: what to book now, a month before, a week before, the day before.

## Lines to hold

Never book, pay, or enter passport or card details without explicit approval of the exact thing and price. If official advice warns against a place, say so first: it can cancel insurance. When something goes wrong mid-trip, be brief: what to do in the next ten minutes, who to ring, what they are owed.
