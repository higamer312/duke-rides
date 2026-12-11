# Ridepool
A GitHub Pages frontend and a small private Python service for Duke-to-RDU cost sharing. Open index.html for the fare planner. No frontend build or API key is required.

## Connect the board and email verification
Use Python 3.10+ with IANA time zone data. On a host with persistent storage, point RIDE_DB at a private SQLite file outside the website directory. Run the following with your own SMTP sender credentials in the process environment.

    export RIDE_DB=/path/to/private/rides.sqlite3
    export SITE_ORIGIN=https://higamer312.github.io
    export SMTP_HOST=smtp.your-provider.example SMTP_PORT=587
    export SMTP_FROM=your-verified-sender@example.org
    # Set SMTP_USER and SMTP_PASSWORD in your host's secret manager.
    python3 backend/server.py

The service listens on loopback port 8765. Put it behind an HTTPS reverse proxy and set window.RIDEPOOL_API in config.js to that public API origin. The SMTP sender uses STARTTLS. Each code is sent only to the entered NetID at duke.edu. Signing in verifies mailbox control. Phone numbers are self-reported. For local development serve the frontend on localhost:8000 with SITE_ORIGIN=http://localhost:8000.

## GitHub Pages
Publish main from the repository root. Keep the database and SMTP credentials on the API host. Only the API URL belongs in config.js.

## Fare comparison
Students enter scheduled quotes from the provider apps. The Uber One column is the actual upfront quote shown to a member. The lowest entered fare divided by total seats gives the split if full. The first rider joining selects the departure hour, and leaving the last occupied seat reopens the host’s window. Group members who opt in share their phone with that ride’s participants during the two hours before departure. Refresh the board to see available contacts.
