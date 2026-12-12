from fastapi import FastAPI, Request
from fastapi.exceptions import HTTPException as FastAPIHTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException


class ErrorDetail(BaseModel):
    code: str
    message: str


class ErrorResponse(BaseModel):
    detail: ErrorDetail


class ApiError(FastAPIHTTPException):
    detail: ErrorDetail

    def __init__(self, status_code: int, code: str, message: str, *, headers: dict[str, str] | None = None):
        super().__init__(status_code, ErrorDetail(code=code, message=message), headers=headers)


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(HTTPException)
    async def handle_http_error(_request: Request, error: HTTPException) -> JSONResponse:
        if isinstance(error, ApiError):
            detail = error.detail
        else:
            message = {
                404: "接口不存在。",
                405: "接口不支持该请求方法。",
            }.get(error.status_code, "请求未能处理。")
            detail = ErrorDetail(code=f"HTTP_{error.status_code}", message=message)
        return JSONResponse(
            ErrorResponse(detail=detail).model_dump(),
            status_code=error.status_code,
            headers=error.headers,
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(_request: Request, _error: RequestValidationError) -> JSONResponse:
        detail = ErrorDetail(code="VALIDATION_ERROR", message="提交的内容不符合要求。")
        return JSONResponse(ErrorResponse(detail=detail).model_dump(), status_code=422)

    @app.exception_handler(500)
    async def handle_unexpected_error(_request: Request, _error: Exception) -> JSONResponse:
        detail = ErrorDetail(code="INTERNAL_ERROR", message="服务暂时不可用，请稍后重试。")
        return JSONResponse(ErrorResponse(detail=detail).model_dump(), status_code=500)
