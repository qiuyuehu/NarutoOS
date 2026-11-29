package com.tencent.morefun.naruto.plugin.RSModel.modules.popup.system
{
    import flash.display.Sprite;
    import flash.events.MouseEvent;
    import flash.text.TextField;

    public final class ItemIconBox extends Sprite
    {
        public var isShow:Boolean = true;
        public var modal:Boolean = true;
        public var data:Array = [{id:1, num:1}];
        public var content:Sprite = new Sprite();
        public var clickCount:int;

        public function ItemIconBox(title:String)
        {
            var text:TextField = new TextField();
            text.name = "txt";
            text.text = title;
            content.addChild(text);
            var button:EscortRewardButton = new EscortRewardButton();
            button.name = "okBtn";
            button.addEventListener(MouseEvent.CLICK, clicked);
            content.addChild(button);
            addChild(content);
        }

        private function clicked(event:MouseEvent):void { clickCount++; }
    }
}
