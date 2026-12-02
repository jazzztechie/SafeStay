from datetime import date
from enum import StrEnum
from pydantic import BaseModel, Field, HttpUrl

class CheckStatus(StrEnum):
    RECORD_FOUND = 'record_found'
    NOT_FOUND = 'not_found'
    COULD_NOT_CHECK = 'could_not_check'
    NEEDS_VERIFICATION = 'needs_verification'

class VerificationStart(BaseModel):
    property_name: str = Field(min_length=2, max_length=160)
    address: str = Field(min_length=5, max_length=500)
    city: str = Field(min_length=2, max_length=100)
    locality: str = Field(min_length=2, max_length=100)
    owner_name: str | None = Field(default=None, max_length=160)

class VerificationCheckInput(BaseModel):
    category: str = Field(min_length=2, max_length=120)
    status: CheckStatus
    description: str = Field(min_length=1, max_length=3000)
    source_url: HttpUrl | None = None
    record_date: date | None = None
    document_id: str | None = None

class QuestionInput(BaseModel):
    property_id: str
    body: str = Field(min_length=5, max_length=2000)

class ReportInput(BaseModel):
    property_id: str
