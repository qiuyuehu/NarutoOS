package crew.cmd
{
    import flash.geom.Point;
    import fixture.NativeCommand;

    public final class OpenCommGiftCommand extends NativeCommand
    {
        public var to:Point;
        public var itemList:Array;
        public var needShowItemWay:Boolean = true;
        public var otherLabel:String;
        public var closeCallback:Function;
        public var otherCallback:Function;
        public var useItemCommand:Object;
        public var mailItems:Array;

        public function OpenCommGiftCommand(items:Array, to:Point)
        {
            this.itemList = items;
            this.to = to;
        }
    }
}
