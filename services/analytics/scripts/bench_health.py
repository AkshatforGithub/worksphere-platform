"""
Latency benchmark for GET /v1/projects/{id}/health against a running service.

    uv run python scripts/bench_health.py --url http://127.0.0.1:8100 --project p_platform --org org_acme -n 500 -c 20

Signs its own service token with ANALYTICS_SERVICE_SECRET (read from the environment or .env).
"""

from __future__ import annotations

import argparse
import asyncio
import statistics
import time
import uuid

import httpx
import jwt

from worksphere_analytics.config import Settings


def make_token(secret: str, org: str) -> str:
    now = int(time.time())
    claims = {
        "sub": "bench",
        "orgId": org,
        "role": "project_manager",
        "iat": now,
        "exp": now + 120,
        "aud": "worksphere-analytics",
        "iss": "worksphere-api",
        "jti": uuid.uuid4().hex,
    }
    return jwt.encode(claims, secret, algorithm="HS256")


async def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--url", default="http://127.0.0.1:8100")
    p.add_argument("--project", default="p_platform")
    p.add_argument("--org", default="org_acme")
    p.add_argument("-n", type=int, default=500)
    p.add_argument("-c", type=int, default=20)
    args = p.parse_args()
    secret = Settings().analytics_service_secret.get_secret_value()  # type: ignore[call-arg]
    headers = {"authorization": f"Bearer {make_token(secret, args.org)}"}
    times: list[float] = []
    errors = 0
    sem = asyncio.Semaphore(args.c)
    async with httpx.AsyncClient(base_url=args.url, headers=headers, timeout=10) as client:

        async def one() -> None:
            nonlocal errors
            async with sem:
                t = time.perf_counter()
                res = await client.get(f"/v1/projects/{args.project}/health")
                times.append((time.perf_counter() - t) * 1000)
                errors += res.status_code != 200

        started = time.perf_counter()
        await asyncio.gather(*(one() for _ in range(args.n)))
        wall = time.perf_counter() - started
    times.sort()
    print(
        f"requests={args.n} concurrency={args.c} errors={errors} throughput={args.n / wall:.0f}/s "
        f"p50={statistics.median(times):.1f}ms p95={times[int(len(times) * 0.95) - 1]:.1f}ms max={times[-1]:.1f}ms"
    )


if __name__ == "__main__":
    asyncio.run(main())
