# Webscrapper Test Website

Tiny local website to test scraping output from a URL parameter.

## Run

From repo root:

```bash
node "Testing/webscrapper/server.mjs"
```

Open:

```text
http://localhost:9091
```

You can pass a URL directly in the query string:

```text
http://localhost:9091/?url=https://example.com
```

The page calls:

- `GET /api/scrape?url=<encoded-url>`

and prints the JSON result into the output textbox.
