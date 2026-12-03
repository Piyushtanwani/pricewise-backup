"""
DEPRECATED: Standalone Data Pipeline Placeholder (BUG-020).

This file previously contained stub scraper functions returning empty lists.
Real retail scraping and catalog ingestion live in the Node.js backend:
  - backend/src/services/stores/
  - backend/src/services/retailerScraperService.ts
  - backend/src/services/priceSync.ts
  - backend/scripts/ingestMobiles.ts

Do not run this script for production data ingestion.
"""

import sys

if __name__ == "__main__":
    print(
        "[DEPRECATED] data-pipeline/main.py is obsolete. "
        "Use backend/scripts/ingestMobiles.ts or backend/src/services/priceSync.ts instead.",
        file=sys.stderr,
    )
    sys.exit(1)
