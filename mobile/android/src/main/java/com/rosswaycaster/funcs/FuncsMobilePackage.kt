package com.rosswaycaster.funcs

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class FuncsMobilePackage : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext) =
        if (name == NativeFuncsMobileSpec.NAME) FuncsMobileModule(reactContext) else null

    override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
        val name = NativeFuncsMobileSpec.NAME
        mapOf(name to ReactModuleInfo(name, FuncsMobileModule::class.java.name, false, false, false, true))
    }
}
