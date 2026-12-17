# Pricing rules

One JSON file per funnel. The Funnel Tester compares the prices a funnel shows with these rules. Only code and these rules decide whether a price is right. The AI never does.

- Start from `example.json`. It has `"example": true`, so it is never used for a real funnel.
- `match` is the funnel's URL without `https://`, for example `funnels.webuildtrades.com/acme/boiler`. Any funnel whose URL starts with it uses the file. If several files match, the longest `match` wins.
- `paths` lists the answers in order and what must happen:
  - `price`: the expected price in pounds.
  - `tolerance`: how far off the price may be, in pounds.
  - `format`: how the price must be written, for example `£1,250` or `£1,250.00`.
  - `priceLabel`: which £ value on the page counts as the price.
  - `nextStep`: what the step after the last answer must show.
  - `ending`: `results` (the funnel reaches the results page) or `disqualified` (it stops without a quote).
- `disqualify` lists the answers that must stop the funnel without a quote. `endingText` is the message the page must show. The tester then goes back and picks another answer. That is fine: the case still passes, because the message was shown.

Answers are matched by their visible text, so `"Yes"` also matches the button "Yes, add a filter".

To run every path, open the website page and use **Run pricing check** under **Pricing & conditions**. The tester walks the quote form once per path, on desktop. Normal tests also check their price when their answers follow one of the paths.

A mismatch **fails** the test and shows the expected and actual values. The checks that run without rules only mark results as **Suspicious**:
- a price of £0, or a broken price (£NaN);
- a total that doesn't add up;
- the price going down after an option is added;
- different prices for the same answers.

Prices often show only after the contact details are sent. Those paths need a test submit (QA test mode on an allowed site). In safe mode they show as "not tested".
