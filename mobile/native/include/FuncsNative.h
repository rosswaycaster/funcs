#pragma once
#ifdef __cplusplus
extern "C" {
#endif
typedef struct FuncsEngineHandle FuncsEngineHandle;
FuncsEngineHandle *funcs_new(const char *directory);
char *funcs_request(const FuncsEngineHandle *engine, const char *json);
void funcs_string_free(char *json);
void funcs_free(FuncsEngineHandle *engine);
#ifdef __cplusplus
}
#endif
