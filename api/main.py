import threading
import uuid
from typing import Annotated, Literal

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, HttpUrl, StringConstraints

import pipeline

pipeline.init_db()
pipeline.OUT.mkdir(exist_ok=True)
app = FastAPI()
app.mount("/output", StaticFiles(directory=pipeline.OUT), name="output")


class JobIn(BaseModel):
    url: HttpUrl
    seconds: int = Field(ge=15, le=30)
    llm: Literal["anthropic", "openai"]
    style: Literal["whiteboard", "manim", "infographic"] = "whiteboard"


class RenameIn(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


@app.post("/jobs")
def create_job(job: JobIn):
    job_id = uuid.uuid4().hex[:12]
    pipeline.create_job(job_id, str(job.url), job.seconds, job.llm, job.style)
    # ponytail: one thread per job, add a queue if concurrent renders matter
    threading.Thread(target=pipeline.run, args=(job_id, str(job.url), job.seconds, job.llm, job.style), daemon=True).start()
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


@app.patch("/jobs/{job_id}")
def rename_job(job_id: str, body: RenameIn):
    if not pipeline.get_job(job_id):
        raise HTTPException(404, "job not found")
    pipeline.update_job(job_id, title=body.title)
    return pipeline.get_job(job_id)
