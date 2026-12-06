import threading
import uuid
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, HttpUrl

import pipeline

pipeline.init_db()
pipeline.OUT.mkdir(exist_ok=True)
app = FastAPI()
app.mount("/output", StaticFiles(directory=pipeline.OUT), name="output")


class JobIn(BaseModel):
    url: HttpUrl
    minutes: int = Field(ge=1, le=5)
    llm: Literal["anthropic", "openai"]


@app.post("/jobs")
def create_job(job: JobIn):
    job_id = uuid.uuid4().hex[:12]
    pipeline.create_job(job_id, str(job.url), job.minutes, job.llm)
    # ponytail: one thread per job, add a queue if concurrent renders matter
    threading.Thread(target=pipeline.run, args=(job_id, str(job.url), job.minutes, job.llm), daemon=True).start()
    return {"id": job_id}


@app.get("/jobs")
def list_jobs():
    return pipeline.list_jobs()


@app.get("/jobs/{job_id}")
def get_job(job_id: str):
    job = pipeline.get_job(job_id)
    if not job:
        raise HTTPException(404, "job not found")
    return job
