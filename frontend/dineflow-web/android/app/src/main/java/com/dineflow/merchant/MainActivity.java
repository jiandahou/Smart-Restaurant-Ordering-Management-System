package com.dineflow.merchant;

import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebSettings;
import androidx.activity.EdgeToEdge;
import com.dineflow.merchant.printing.DeviceCredentialStore;
import com.dineflow.merchant.printing.DineFlowPrinterPlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(DineFlowPrinterPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        if (bridge != null) {
            bridge.getWebView().getSettings().setMixedContentMode(BuildConfig.DEBUG
                ? WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE : WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        applyScreenPreference();
    }

    public void applyScreenPreference() {
        if (new DeviceCredentialStore(this).getKeepScreenAwake()) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
    }
}
