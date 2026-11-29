package com.tencent.morefun.naruto.plugin.expeditionary.newExpedition.view
{
    import com.tencent.morefun.naruto.plugin.ui.base.BitmapText;
    import com.tencent.morefun.naruto.plugin.ui.box.BoxManager;
    import flash.events.MouseEvent;
    import fixture.NativeBox;
    import fixture.NativeClip;

    public final class ExpeditionaryMainView extends NativeBox
    {
        public var claims:int;
        public var exits:int;

        public function ExpeditionaryMainView(brazil:Boolean, claim:Function)
        {
            super("ExpeditionaryMainView");
            var bottom:NativeClip = new NativeClip();
            var right:NativeClip = new NativeClip();
            var resetButton:NativeClip = new NativeClip("resetBtn");
            resetButton.label = brazil ? "Renovar (restam 0 vezes)" : "重置（剩余0次）";
            var claimButton:NativeClip = new NativeClip("onekeyBtn");
            claimButton.addEventListener(MouseEvent.CLICK, function(event:MouseEvent):void
            {
                claims++;
                claim();
            });
            var exitButton:NativeClip = new NativeClip("btn_close");
            exitButton.addEventListener(MouseEvent.CLICK, onExit);
            bottom.resetBtn = resetButton;
            bottom.onekeyBtn = claimButton;
            bottom.addChild(resetButton);
            bottom.addChild(claimButton);
            bottom.addChild(new BitmapText("100/100"));
            right.btn_close = exitButton;
            right.addChild(exitButton);
            content.bottomMC = bottom;
            content.rightareaMC = right;
            content.addChild(bottom);
            content.addChild(right);
        }

        private function onExit(event:MouseEvent):void
        {
            exits++;
            BoxManager.beginHide(this);
        }
    }
}
