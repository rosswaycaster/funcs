package com.rosswaycaster.funcs

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule

@ReactModule(name = NativeFuncsMobileSpec.NAME)
class FuncsMobileModule(context: ReactApplicationContext) : NativeFuncsMobileSpec(context) {
    // Importing the package for synchronous helpers must work even on a
    // device without the native ABI. Only a neural request needs JNI.
    private var engine: FuncsEngine? = null
    private var invalidated = false

    @Synchronized
    override fun request(json: String, promise: Promise) {
        if (invalidated) {
            promise.reject("E_FUNCS", "FuncsMobile is no longer active.")
            return
        }
        val current = try {
            engine ?: FuncsEngine(reactApplicationContext).also { engine = it }
        } catch (error: LinkageError) {
            promise.reject("E_FUNCS_ABI", "Cannot load Funcs. Rebuild for arm64-v8a or x86_64.", error)
            return
        } catch (error: IllegalStateException) {
            promise.reject("E_FUNCS", error)
            return
        }
        current.request(json) { result ->
            result.fold({ promise.resolve(it) }, { promise.reject("E_FUNCS", it) })
        }
    }

    @Synchronized
    override fun invalidate() {
        invalidated = true
        engine?.close()
        engine = null
        super.invalidate()
    }
}
