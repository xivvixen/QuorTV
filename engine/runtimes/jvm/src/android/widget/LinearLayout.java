package android.widget;

import android.content.Context;
import android.view.View;
import android.view.ViewGroup;

/** Minimal Android LinearLayout stub for TVBox JAR spiders running in JVM. */
public class LinearLayout extends ViewGroup {
    public static final int HORIZONTAL = 0;
    public static final int VERTICAL = 1;

    private Context context;
    private int orientation = VERTICAL;

    public static class LayoutParams extends ViewGroup.LayoutParams {
        public float weight;
        public int gravity = -1;
        public int leftMargin, topMargin, rightMargin, bottomMargin;

        public LayoutParams(int width, int height) {
            super(width, height);
        }

        public LayoutParams(int width, int height, float weight) {
            super(width, height);
            this.weight = weight;
        }

        public void setMargins(int l, int t, int r, int b) {
            leftMargin = l; topMargin = t; rightMargin = r; bottomMargin = b;
        }
    }

    public LinearLayout(Context context) {
        this.context = context;
    }

    public Context getContext() { return context; }
    public void setOrientation(int orientation) { this.orientation = orientation; }
    public int getOrientation() { return orientation; }
    public void setGravity(int gravity) {}
    public void setPadding(int left, int top, int right, int bottom) {}
    public void addView(View child) {}
    public void addView(View child, ViewGroup.LayoutParams params) {}
}
